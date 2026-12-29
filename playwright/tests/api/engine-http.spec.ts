// The engine's public HTTP API (/v1), as an application uses it.
import { test, expect } from "@playwright/test";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

async function call(request: import("@playwright/test").APIRequestContext, method: string, args: unknown[]) {
  const response = await request.post(`/v1/${method}`, { headers: appHeaders(), data: args });
  expect(response.status(), `${method}: ${await response.text()}`).toBe(200);
  return (await response.json()).result;
}

test("health answers without a key", async ({ request }) => {
  const response = await request.get("/health");
  expect(response.ok()).toBeTruthy();
});

test("strings: set, get, incr, expire, ttl, del", async ({ request }) => {
  await call(request, "set", ["e2e:str", "hello"]);
  expect(await call(request, "get", ["e2e:str"])).toBe("hello");
  await call(request, "set", ["e2e:n", 41]);
  expect(await call(request, "incr", ["e2e:n"])).toBe(42);
  await call(request, "expire", ["e2e:str", 60_000]);
  const ttl = await call(request, "ttl", ["e2e:str"]);
  expect(ttl).toBeGreaterThan(0);
  expect(await call(request, "del", ["e2e:str"])).toBe(1);
  expect(await call(request, "get", ["e2e:str"])).toBeNull();
});

test("getAllKeysPage: search does not match the server ID in the stored key", async ({ request }) => {
  await call(request, "set", ["e2e:searched", 1]);
  const page = async (search: string) => (await call(request, "getAllKeysPage", [{ search }])).entries.map((e: { key: string }) => e.key);
  expect(await page("E2E:SEARCHED")).toEqual(["s:e2e:searched"]);
  expect(await page("client:")).toEqual([]);
  await call(request, "del", ["e2e:searched"]);
});

test("GET form of a read: /v1/get/<key>", async ({ request }) => {
  await call(request, "set", ["e2e:get-form", "via-get"]);
  const response = await request.get("/v1/get/e2e:get-form", { headers: appHeaders() });
  expect(response.ok()).toBeTruthy();
  expect((await response.json()).result).toBe("via-get");
});

test("JSON values come back as JSON", async ({ request }) => {
  const value = { user: 42, tags: ["a", "b"], nested: { ok: true } };
  await call(request, "set", ["e2e:json", value]);
  expect(await call(request, "get", ["e2e:json"])).toEqual(value);
});

test("lists, hashes and sorted sets", async ({ request }) => {
  await call(request, "del", ["e2e:list"]);
  await call(request, "rpush", ["e2e:list", ["a", "b", "c"]]);
  expect(await call(request, "lrange", ["e2e:list", 0, -1])).toEqual(["a", "b", "c"]);
  expect(await call(request, "lpop", ["e2e:list"])).toBe("a");

  await call(request, "hset", ["e2e:hash", "field", "value"]);
  expect(await call(request, "hget", ["e2e:hash", "field"])).toBe("value");

  await call(request, "zset", ["e2e:z", "two", 2]);
  await call(request, "zset", ["e2e:z", "one", 1]);
  const range = await call(request, "zrange", ["e2e:z", 0, -1]);
  expect(JSON.stringify(range)).toMatch(/one[\s\S]*two/);
});

test("a wrong API key and an unknown server are refused", async ({ request }) => {
  const wrongKey = await request.post("/v1/get", { headers: { ...appHeaders(), "X-API-Key": "not-the-key" }, data: ["k"] });
  expect([401, 403]).toContain(wrongKey.status());
  const unknown = await request.post("/v1/get", { headers: { "X-Server-Id": "nobody", "X-API-Key": "nothing" }, data: ["k"] });
  expect([401, 403]).toContain(unknown.status());
  const none = await request.post("/v1/get", { data: ["k"] });
  expect([401, 403]).toContain(none.status());
});

test("an unknown method and a bad body are client errors", async ({ request }) => {
  const unknown = await request.post("/v1/no-such-method", { headers: appHeaders(), data: [] });
  expect(unknown.status()).toBeGreaterThanOrEqual(400);
  expect(unknown.status()).toBeLessThan(500);
  const bad = await request.post("/v1/set", { headers: { ...appHeaders(), "Content-Type": "application/json" }, data: "{not json" });
  expect(bad.status()).toBe(400);
});

test("keys written by one server are not visible to another", async ({ request }) => {
  await call(request, "set", ["e2e:private", "mine"]);
  const dashboard = await request.post(`${stack().dashboard.url}/api/servers`, { data: { address: "e2e-other", apiKey: "e2e-other-key-0123456789" } });
  expect(dashboard.ok(), await dashboard.text()).toBeTruthy();
  const other = await request.post("/v1/get", { headers: { "X-Server-Id": "e2e-other", "X-API-Key": "e2e-other-key-0123456789" }, data: ["e2e:private"] });
  expect(other.status()).toBe(200);
  expect((await other.json()).result).toBeNull();
});
