// Event topics over the engine's HTTP API (step 12.4): consumer groups through
// POST /v1/<operation>, a blocking read woken by a write, replay by time.
import { test, expect, type APIRequestContext } from "@playwright/test";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

async function call(request: APIRequestContext, method: string, args: unknown[]) {
  const response = await request.post(`/v1/${method}`, { headers: appHeaders(), data: args });
  const body = await response.text();
  expect(response.status(), `${method}: ${body}`).toBe(200);
  return JSON.parse(body).result;
}

test("a topic with a consumer group: publish, consume, ack, claim", async ({ request }) => {
  const topic = `e2e:topic:${Date.now()}`;
  expect(await call(request, "xgroupCreate", [topic, "billing", "$", { mkstream: true }])).toBe(true);
  for (const n of [1, 2, 3]) await call(request, "xadd", [topic, { order: n }]);

  const [batch] = await call(request, "xreadgroup", ["billing", "worker-1", { [topic]: ">" }, { count: 2 }]);
  expect(batch.key).toBe(topic);
  expect(batch.entries.map((e: { fields: { order: number } }) => e.fields.order)).toEqual([1, 2]);

  const summary = await call(request, "xpending", [topic, "billing"]);
  expect(summary.count).toBe(2);
  expect(await call(request, "xack", [topic, "billing", [batch.entries[0].id]])).toBe(1);

  const claimed = await call(request, "xautoclaim", [topic, "billing", "worker-2", 0, "0-0", { count: 10 }]);
  expect(claimed.entries).toHaveLength(1);
  const [group] = await call(request, "xinfoGroups", [topic]);
  expect(group).toMatchObject({ name: "billing", pending: 1, lag: 1 });
  expect(await call(request, "xlen", [topic])).toBe(3);
});

test("a blocking read returns as soon as an entry is added", async ({ request }) => {
  const topic = `e2e:block:${Date.now()}`;
  await call(request, "xgroupCreate", [topic, "g", "$", { mkstream: true }]);
  const started = Date.now();
  const reading = call(request, "xreadgroup", ["g", "c", { [topic]: ">" }, { block: 10_000 }]);
  await new Promise((r) => setTimeout(r, 300));
  await call(request, "xadd", [topic, { hello: "world" }]);
  const [result] = await reading;
  expect(result.entries).toHaveLength(1);
  expect(Date.now() - started).toBeLessThan(5_000);
});

test("replay from a time, trim by age, and errors", async ({ request }) => {
  const topic = `e2e:replay:${Date.now()}`;
  // Entry IDs are "<engine ms>-<seq>": replay from the millisecond after entry 1.
  const first: string = await call(request, "xadd", [topic, { n: 1 }]);
  const since = Number(first.split("-")[0]) + 1;
  await new Promise((r) => setTimeout(r, 20));
  await call(request, "xadd", [topic, { n: 2 }]);
  const [replay] = await call(request, "xread", [{ [topic]: `${since}-0` }]);
  expect(replay.entries.map((e: { fields: { n: number } }) => e.fields.n)).toEqual([2]);
  expect(await call(request, "xtrim", [topic, { maxage: 0 }])).toBe(2);

  const noGroup = await request.post("/v1/xreadgroup", { headers: appHeaders(), data: ["nope", "c", { [topic]: ">" }] });
  expect(noGroup.status()).toBe(400);
  expect(await noGroup.text()).toContain("NOGROUP");
  const tooLong = await request.post("/v1/xreadgroup", { headers: appHeaders(), data: ["g", "c", { [topic]: ">" }, { block: 60_001 }] });
  expect(tooLong.status()).toBe(400);
});

test("the new operations are listed by GET /v1", async ({ request }) => {
  const list = await (await request.get("/v1", { headers: appHeaders() })).json();
  const names = JSON.stringify(list);
  for (const name of ["xreadgroup", "xack", "xpending", "xautoclaim", "xinfoGroups", "xtrim"]) expect(names).toContain(name);
});
