// A backup holds queues, consumer groups, locks and elections too, and a restore brings them back.
// It replaces all data, so this spec has an engine and dashboard of its own.
import { test, expect, request as requests } from "@playwright/test";
import { startStack, type Stack } from "../../lib/stack.ts";
import { stack } from "../../lib/env.ts";

test("back up and restore: queued jobs, consumer groups, locks and leaders survive", async () => {
  test.setTimeout(120_000);
  process.env.SSDB_DASHBOARD_BIN ??= stack().dashboard.binary;
  const own: Stack = await startStack();
  const api = await requests.newContext({ baseURL: own.dashboard.url, extraHTTPHeaders: { origin: own.dashboard.url }, storageState: { cookies: [], origins: [] } });
  try {
    const post = async (path: string, data: unknown) => {
      const response = await api.post(path, { data });
      const text = await response.text();
      expect(response.status(), `${path}: ${text}`).toBe(200);
      return JSON.parse(text);
    };
    await post("/api/setup", { username: "e2e", password: "e2e-backup-password", token: own.dashboard.setupToken }); // throw-away
    const call = async (method: string, ...args: unknown[]) => (await post("/api/operations", { method, args, confirmed: true })).result;

    await call("set", "plain", 1);
    await call("queueAdd", "mail", { to: "asha" });
    await call("queueAdd", "mail", { to: "ravi" }, { delay: 3_600_000 });
    await call("xadd", "events", { n: 1 });
    await call("xgroupCreate", "events", "billing", "0-0");
    await call("lockAcquire", "nightly", "worker-1", { ttl: 600_000 });
    await call("leaderElect", "workers", "worker-1", { ttl: 600_000 });
    const state = async () => ({
      plain: await call("get", "plain"), queue: await call("queueCounts", "mail"), jobs: await call("queueList", "mail", "waiting"),
      groups: await call("xinfoGroups", "events"), lock: await call("lockInfo", "nightly"), leader: await call("leaderGet", "workers"),
    });
    const before = await state();
    expect(before.queue).toMatchObject({ waiting: 1, delayed: 1 });
    expect(before.groups).toHaveLength(1);

    await post("/api/backups", { action: "create" });
    const { backups } = await (await api.get("/api/backups")).json();
    expect(backups).toHaveLength(1);

    await call("queueDelete", "mail");
    await call("xgroupDestroy", "events", "billing");
    await call("lockRelease", "nightly", "worker-1");
    await call("queueAdd", "added-later", 1);
    await post("/api/backups", { action: "restore", name: backups[0].name, mode: "replace" });
    expect(await state()).toEqual(before);
    expect((await call("queueCounts", "added-later")).waiting).toBe(0);
  } finally {
    await api.dispose();
    await own.stop();
  }
});
