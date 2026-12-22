// The dashboard's JSON API, signed in as the admin global-setup created.
import { test, expect } from "@playwright/test";
import { stack } from "../../lib/env.ts";

test.use({ baseURL: stack().dashboard.url });

test("health and session", async ({ request }) => {
  expect((await request.get("/healthz")).ok()).toBeTruthy();
  const session = await (await request.get("/api/session")).json();
  expect(JSON.stringify(session)).toContain(stack().admin.username);
});

test("overview, stats and storage answer", async ({ request }) => {
  for (const path of ["/api/overview", "/api/stats", "/api/storage"]) {
    const r = await request.get(path);
    expect(r.ok(), `${path}: ${r.status()} ${await r.text()}`).toBeTruthy();
  }
});

test("operations: the list, then set and get through the dashboard", async ({ request }) => {
  const list = await (await request.get("/api/operations")).json();
  expect(Array.isArray(list)).toBeTruthy();
  expect(list.map((o: { name: string }) => o.name)).toEqual(expect.arrayContaining(["get", "set"]));
  const set = await request.post("/api/operations", { data: { method: "set", args: ["e2e:dash", "from-dashboard"], wire: 2 } });
  expect(set.ok(), await set.text()).toBeTruthy();
  const get = await request.post("/api/operations", { data: { method: "get", args: ["e2e:dash"], wire: 2 } });
  expect(JSON.stringify(await get.json())).toContain("from-dashboard");
});

test("allowed servers include the e2e app", async ({ request }) => {
  const servers = await (await request.get("/api/servers")).json();
  expect(JSON.stringify(servers)).toContain(stack().app.serverId);
});

test("without a session the API is refused", async ({ playwright }) => {
  const anonymous = await playwright.request.newContext({ baseURL: stack().dashboard.url, storageState: { cookies: [], origins: [] } });
  const r = await anonymous.get("/api/overview");
  expect([401, 403]).toContain(r.status());
  const login = await anonymous.post("/api/login", { data: { type: "local", username: stack().admin.username, password: "wrong-password" } });
  expect([400, 401, 403]).toContain(login.status());
  await anonymous.dispose();
});
