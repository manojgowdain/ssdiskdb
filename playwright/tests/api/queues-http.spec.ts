// Job queues over the engine's HTTP API (step 12.5): add, reserve, ack, fail
// with retries into the dead-letter list, a blocking reserve, pause and limits.
import { test, expect, type APIRequestContext } from "@playwright/test";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

async function call(request: APIRequestContext, method: string, args: unknown[]) {
  const response = await request.post(`/v1/${method}`, { headers: appHeaders(), data: args });
  const body = await response.text();
  expect(response.status(), `${method}: ${body}`).toBe(200);
  return JSON.parse(body).result;
}

test("add, reserve by priority, ack with a result, dedupe by jobId", async ({ request }) => {
  const q = `e2e-q-${Date.now()}`;
  await call(request, "queueAdd", [q, { n: "low" }, { priority: 5 }]);
  await call(request, "queueAdd", [q, { n: "high" }, { priority: 1 }]);
  expect(await call(request, "queueAdd", [q, { n: "once" }, { jobId: "welcome-1", priority: 9 }])).toBe("welcome-1");
  expect(await call(request, "queueAdd", [q, { n: "again" }, { jobId: "welcome-1" }])).toBe("welcome-1");

  const jobs = await call(request, "queueReserve", [q, "worker-1", { count: 2, visibility: 30_000 }]);
  expect(jobs.map((j: { data: { n: string } }) => j.data.n)).toEqual(["high", "low"]);
  expect(jobs[0]).toMatchObject({ state: "active", worker: "worker-1", attemptsMade: 1 });
  expect(await call(request, "queueAck", [q, jobs[0].id, { ok: true }])).toBe(true);
  expect(await call(request, "queueGet", [q, jobs[0].id])).toMatchObject({ state: "completed", result: { ok: true } });
  expect(await call(request, "queueCounts", [q])).toMatchObject({ waiting: 1, active: 1, completed: 1 });
  expect(await call(request, "queueDelete", [q])).toBe(true);
});

test("failed jobs retry, then land in the dead list and can be retried", async ({ request }) => {
  const q = `e2e-dead-${Date.now()}`;
  const id = await call(request, "queueAdd", [q, "x", { attempts: 2 }]);
  await call(request, "queueReserve", [q, "w", {}]);
  expect(await call(request, "queueFail", [q, id, "first"])).toBe("waiting");
  await call(request, "queueReserve", [q, "w", {}]);
  expect(await call(request, "queueFail", [q, id, "second"])).toBe("dead");
  const [dead] = await call(request, "queueList", [q, "dead"]);
  expect(dead).toMatchObject({ id, error: "second", attemptsMade: 2 });
  expect(await call(request, "queueRetry", [q, id])).toBe(true);
  expect(await call(request, "queueCounts", [q])).toMatchObject({ waiting: 1, dead: 0 });
});

test("a blocking reserve returns as soon as a job is added; pause holds jobs", async ({ request }) => {
  const q = `e2e-block-${Date.now()}`;
  const started = Date.now();
  const reserving = call(request, "queueReserve", [q, "w", { block: 10_000 }]);
  await new Promise((r) => setTimeout(r, 300));
  await call(request, "queueAdd", [q, "wake"]);
  expect((await reserving).map((j: { data: string }) => j.data)).toEqual(["wake"]);
  expect(Date.now() - started).toBeLessThan(5_000);

  await call(request, "queuePause", [q]);
  await call(request, "queueAdd", [q, "held"]);
  expect(await call(request, "queueReserve", [q, "w", {}])).toEqual([]);
  await call(request, "queueResume", [q]);
  expect(await call(request, "queueReserve", [q, "w", {}])).toHaveLength(1);
});

test("bad options are a 400, and the operations are listed under Queues", async ({ request }) => {
  const bad = await request.post("/v1/queueAdd", { headers: appHeaders(), data: ["q", 1, { repeat: { cron: "nope" } }] });
  expect(bad.status()).toBe(400);
  const list = await (await request.get("/v1", { headers: appHeaders() })).json();
  const text = JSON.stringify(list);
  for (const name of ["queueAdd", "queueReserve", "queueAck", "queueFail", "queueCounts"]) expect(text).toContain(name);
  expect(text).toContain("Queues");
});
