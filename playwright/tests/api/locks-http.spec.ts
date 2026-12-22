// Locks and coordination over the engine's HTTP API (step 12.6): leases with
// fencing tokens, semaphores, read/write locks, a blocking acquire and
// leader election.
import { test, expect, type APIRequestContext } from "@playwright/test";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

async function call(request: APIRequestContext, method: string, args: unknown[]) {
  const response = await request.post(`/v1/${method}`, { headers: appHeaders(), data: args });
  const body = await response.text();
  expect(response.status(), `${method}: ${body}`).toBe(200);
  return JSON.parse(body).result;
}

test("a lock is held by one owner; tokens keep increasing", async ({ request }) => {
  const lock = `e2e-lock-${Date.now()}`;
  const first = await call(request, "lockAcquire", [lock, "w1", { ttl: 10_000 }]);
  expect(first.token).toBe(1);
  expect(await call(request, "lockAcquire", [lock, "w2"])).toBeNull();
  expect(await call(request, "lockValid", [lock, 1])).toBe(true);
  expect((await call(request, "lockRenew", [lock, "w1", 10_000])).token).toBe(1);
  expect(await call(request, "lockRelease", [lock, "w1"])).toBe(true);
  expect(await call(request, "lockValid", [lock, 1])).toBe(false);
  expect((await call(request, "lockAcquire", [lock, "w2"])).token).toBe(2);
  const info = await call(request, "lockInfo", [lock]);
  expect(info).toMatchObject({ fence: 2, holders: [{ owner: "w2", token: 2, mode: "write" }] });
});

test("semaphores and read/write locks", async ({ request }) => {
  const pool = `e2e-pool-${Date.now()}`;
  expect(await call(request, "lockAcquire", [pool, "a", { limit: 2 }])).not.toBeNull();
  expect(await call(request, "lockAcquire", [pool, "b", { limit: 2 }])).not.toBeNull();
  expect(await call(request, "lockAcquire", [pool, "c", { limit: 2 }])).toBeNull();

  const doc = `e2e-rw-${Date.now()}`;
  expect(await call(request, "lockAcquire", [doc, "r1", { mode: "read" }])).not.toBeNull();
  expect(await call(request, "lockAcquire", [doc, "r2", { mode: "read" }])).not.toBeNull();
  expect(await call(request, "lockAcquire", [doc, "w"])).toBeNull();
});

test("a blocking acquire gets the lock as soon as it is released", async ({ request }) => {
  const lock = `e2e-wait-${Date.now()}`;
  await call(request, "lockAcquire", [lock, "a", { ttl: 30_000 }]);
  const started = Date.now();
  const waiting = call(request, "lockAcquire", [lock, "b", { block: 10_000 }]);
  await new Promise((r) => setTimeout(r, 300));
  await call(request, "lockRelease", [lock, "a"]);
  expect((await waiting).token).toBe(2);
  expect(Date.now() - started).toBeLessThan(5_000);
});

test("leader election: one leader until it resigns", async ({ request }) => {
  const group = `e2e-leader-${Date.now()}`;
  expect(await call(request, "leaderElect", [group, "n1", { ttl: 10_000 }])).not.toBeNull();
  expect(await call(request, "leaderElect", [group, "n2"])).toBeNull();
  expect(await call(request, "leaderGet", [group])).toMatchObject({ leader: "n1" });
  expect(await call(request, "leaderResign", [group, "n1"])).toBe(true);
  expect(await call(request, "leaderElect", [group, "n2"])).not.toBeNull();

  const bad = await request.post("/v1/lockAcquire", { headers: appHeaders(), data: ["x", "a", { ttl: 0 }] });
  expect(bad.status()).toBe(400);
});
