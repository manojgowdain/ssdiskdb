// Step 13.1: a new engine folder stores only salted hashes of API keys.
// A generated key is shown once, when it is created or reissued; listings
// show "••••" and its last 4 characters, and the key still works.
import { test, expect } from "@playwright/test";
import { stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

test("a generated key is shown once, listed masked, and works", async ({ request }) => {
  const dashboard = stack().dashboard.url;
  await request.delete(`${dashboard}/api/servers`, { data: { address: "e2e-hashed" } });
  const created = await request.post(`${dashboard}/api/servers`, { data: { address: "e2e-hashed" } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { apiKey } = await created.json();
  expect(apiKey).toMatch(/^ssdb_[0-9a-f]{32}$/);

  const listed = await (await request.get(`${dashboard}/api/servers`)).json();
  const row = listed.find((s: { address: string }) => s.address === "e2e-hashed");
  expect(row.apiKey).toBe(`••••${apiKey.slice(-4)}`);
  expect(JSON.stringify(listed)).not.toContain(apiKey);

  const headers = { "X-Server-Id": "e2e-hashed", "X-API-Key": apiKey };
  expect((await request.post("/v1/set", { headers, data: ["e2e:hashed", "yes"] })).status()).toBe(200);
  const wrong = await request.post("/v1/get", { headers: { ...headers, "X-API-Key": `${apiKey}x` }, data: ["e2e:hashed"] });
  expect([401, 403]).toContain(wrong.status());

  // Reissue: the new key is in the answer, the old one stops working.
  const reissued = await request.post(`${dashboard}/api/servers/reissue-key`, { data: { address: "e2e-hashed" } });
  expect(reissued.ok(), await reissued.text()).toBeTruthy();
  const renewed = (await reissued.json()).apiKey;
  expect(renewed).not.toBe(apiKey);
  expect([401, 403]).toContain((await request.post("/v1/get", { headers, data: ["e2e:hashed"] })).status());
  const fresh = await request.post("/v1/get", { headers: { ...headers, "X-API-Key": renewed }, data: ["e2e:hashed"] });
  expect((await fresh.json()).result).toBe("yes");
  await request.delete(`${dashboard}/api/servers`, { data: { address: "e2e-hashed" } });
});
