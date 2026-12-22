// The Queues, Streams and Locks pages (step 12.9): an application adds a
// job, an event and a lock through the engine's HTTP API, and each shows up.
import { request as http } from "@playwright/test";
import { appHeaders, stack } from "../../lib/env.ts";
import { expect, open, test } from "../../lib/dashboard.ts";

async function call(method: string, args: unknown[]) {
  const api = await http.newContext({ baseURL: stack().engine.http });
  const response = await api.post(`/v1/${method}`, { headers: appHeaders(), data: args });
  expect(response.status(), `${method}: ${await response.text()}`).toBe(200);
  const { result } = await response.json();
  await api.dispose();
  return result;
}

test("Queues: a dead job can be found and retried", async ({ page }) => {
  const queue = `e2e-ui-q-${Date.now()}`;
  await call("queueAdd", [queue, { to: "someone" }]);
  const [job] = await call("queueReserve", [queue, "w1", { count: 1 }]);
  await call("queueFail", [queue, job.id, "mailbox full"]);

  await open(page, "queues", "Queues");
  const row = page.getByRole("table", { name: "Queues" }).getByRole("row").filter({ hasText: queue });
  await expect(row).toBeVisible();
  await row.getByRole("button").click();
  await page.getByRole("button", { name: "dead", exact: true }).click();
  const jobs = page.getByRole("table", { name: "Jobs" });
  await expect(jobs).toContainText("mailbox full");
  await jobs.getByRole("button", { name: "Retry" }).click();
  await expect(jobs).toContainText("No dead jobs.");
  await expect.poll(async () => (await call("queueCounts", [queue])).waiting).toBe(1);
  await call("queueDelete", [queue]);
});

test("Streams: a group's pending entries and the newest entry show", async ({ page }) => {
  const topic = `e2e-ui-t-${Date.now()}`;
  await call("xgroupCreate", [topic, "billing", "$", { mkstream: true }]);
  await call("xadd", [topic, { order: 1 }]);
  const id = await call("xadd", [topic, { order: 2 }]);
  await call("xreadgroup", ["billing", "c1", { [topic]: ">" }, { count: 1 }]);

  await open(page, "streams", "Streams");
  const row = page.getByRole("table", { name: "Streams" }).getByRole("row").filter({ hasText: topic });
  await expect(row).toBeVisible();
  await row.getByRole("button").click();
  const groups = page.getByRole("table", { name: "Consumer groups" });
  await expect(groups.getByRole("row").filter({ hasText: "billing" })).toContainText("1");
  await expect(page.getByRole("table", { name: "Entries" }).getByRole("row").nth(1)).toContainText(id);
});

test("Locks: the holder and its fencing token show", async ({ page }) => {
  const name = `e2e-ui-lock-${Date.now()}`;
  const lease = await call("lockAcquire", [name, "worker-7", { ttl: 60_000 }]);

  await open(page, "locks", "Locks");
  const row = page.getByRole("table", { name: "Locks" }).getByRole("row").filter({ hasText: name });
  await expect(row).toContainText("worker-7");
  await expect(row).toContainText(String(lease.token));
  await call("lockRelease", [name, "worker-7"]);
  await expect(row).toContainText("free", { timeout: 10_000 });
});
