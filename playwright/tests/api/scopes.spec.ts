// Step 13.2: per-key scopes. An admin limits what one API key may do
// (permissions read/write/publish/subscribe and key patterns) through the
// dashboard; the engine applies it at once on HTTP and the Redis protocol.
import { test, expect, type APIRequestContext } from "@playwright/test";
import { connect, type Socket } from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

const ID = "e2e-scoped";

async function redis(user: string, key: string) {
  const socket: Socket = connect(stack().engine.resp, "127.0.0.1");
  await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  let received = "";
  socket.on("data", (chunk) => { received += chunk.toString(); });
  const send = (...parts: string[]) => socket.write(`*${parts.length}\r\n${parts.map((p) => `$${Buffer.byteLength(p)}\r\n${p}\r\n`).join("")}`);
  const until = async (text: string) => {
    await expect.poll(() => received.includes(text), { message: `waiting for ${JSON.stringify(text)} in ${JSON.stringify(received)}` }).toBe(true);
    const all = received; received = ""; return all;
  };
  send("AUTH", user, key);
  await until("+OK");
  return { send, until, close: () => socket.end() };
}

async function setScopes(request: APIRequestContext, scopes: unknown, address = ID) {
  const response = await request.post(`${stack().dashboard.url}/api/servers/scopes`, { data: { address, scopes } });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function unregister(request: APIRequestContext, address = ID) {
  await request.fetch(`${stack().dashboard.url}/api/servers`, { method: "DELETE", data: { address } });
}

test("scopes limit operations, keys and pub/sub on HTTP and RESP", async ({ request }) => {
  const dashboard = stack().dashboard.url;
  await unregister(request);
  const created = await request.post(`${dashboard}/api/servers`, { data: { address: ID } });
  const { apiKey } = await created.json();
  const headers = { "X-Server-Id": ID, "X-API-Key": apiKey };
  const v1 = (op: string, args: unknown[]) => request.post(`/v1/${op}`, { headers, data: args });
  expect((await v1("set", ["cache:a", "1"])).status()).toBe(200);
  expect((await v1("set", ["secret", "2"])).status()).toBe(200);

  await setScopes(request, { permissions: ["read"], keys: ["cache:*"] });
  const listed = await (await request.get(`${dashboard}/api/servers`)).json();
  expect(listed.find((s: { address: string }) => s.address === ID).scopes).toEqual({ keys: ["cache:*"], permissions: ["read"] });

  expect((await (await v1("get", ["cache:a"])).json()).result).toBe("1");
  const write = await v1("set", ["cache:a", "x"]);
  expect(write.status()).toBe(403);
  expect(await write.text()).toContain("NOPERM");
  expect((await v1("get", ["secret"])).status()).toBe(403);
  expect((await v1("keys", ["*"])).status()).toBe(403);
  expect((await request.post("/v1/publish", { headers, data: { subject: "news", message: "x" } })).status()).toBe(403);

  // The Redis protocol: the same rules, as NOPERM errors.
  const r = await redis(ID, apiKey);
  r.send("GET", "cache:a");
  expect(await r.until("\r\n1\r\n")).toContain("$1");
  r.send("SET", "cache:a", "y");
  expect(await r.until("\r\n")).toMatch(/^-NOPERM /);
  r.send("GET", "secret");
  expect(await r.until("\r\n")).toMatch(/^-NOPERM /);
  r.send("KEYS", "*");
  expect(await r.until("\r\n")).toMatch(/^-NOPERM /);
  r.send("PUBLISH", "news", "x");
  expect(await r.until("\r\n")).toMatch(/^-NOPERM /);

  // New scopes apply to the open connection at its next command.
  await setScopes(request, null);
  r.send("SET", "cache:a", "z");
  await r.until("+OK");
  r.close();
  expect((await (await v1("get", ["secret"])).json()).result).toBe("2");
  await unregister(request);
});

// Step 13.4: a per-key request limit (the engine's GCRA, kept in memory).
test("a request limit refuses with 429 on HTTP and an error on RESP", async ({ request }) => {
  const dashboard = stack().dashboard.url;
  for (const id of ["e2e-limited-http", "e2e-limited-resp"]) {
    await unregister(request, id);
    const created = await request.post(`${dashboard}/api/servers`, { data: { address: id } });
    const { apiKey } = await created.json();
    await setScopes(request, { rate: { limit: 3, period: 60000 } }, id);
    if (id.endsWith("http")) {
      const headers = { "X-Server-Id": id, "X-API-Key": apiKey };
      for (let i = 0; i < 3; i++) expect((await request.post("/v1/get", { headers, data: ["a"] })).status()).toBe(200);
      const over = await request.post("/v1/get", { headers, data: ["a"] });
      expect(over.status()).toBe(429);
      expect(await over.text()).toMatch(/retry in \d+ ms/);
    } else {
      // AUTH counts one, then each command one.
      const r = await redis(id, apiKey);
      r.send("GET", "a");
      await r.until("\r\n");
      r.send("GET", "a");
      await r.until("\r\n");
      r.send("GET", "a");
      expect(await r.until("\r\n")).toMatch(/^-ERR the request limit of this API key is reached: retry in \d+ ms/);
      r.close();
    }
    await unregister(request, id);
  }
});

test("blocking, reissuing and removing a registration take effect on existing connections", async ({ request }) => {
  const id = "e2e-registry-refresh";
  const { engine, dashboard } = stack();
  const sdk = createRequire(import.meta.url)(fileURLToPath(new URL("../../../node-sdk/dist/cjs/index.js", import.meta.url)));
  const url = `${dashboard.url}/api/servers`;
  await unregister(request, id);
  const created = await request.post(url, { data: { address: id } });
  expect(created.ok()).toBeTruthy();
  const { apiKey } = await created.json();
  const grpc = async (key: string) => sdk.connect(`ssdiskdb://${key}@${engine.grpc}/${id}`);
  const http = (key: string) => request.post("/v1/get", { headers: { "X-Server-Id": id, "X-API-Key": key }, data: ["check"] });
  const old = await grpc(apiKey);
  const r = await redis(id, apiKey);
  const rejected = async (key: string, db: any) => {
    expect([401, 403]).toContain((await http(key)).status());
    await expect(db.get("check")).rejects.toThrow();
    r.send("GET", "check");
    expect(await r.until("\r\n")).toMatch(/^-NOAUTH/);
  };
  try {
    await old.set("check", "yes");
    expect((await http(apiKey)).status()).toBe(200);
    r.send("GET", "check"); await r.until("yes\r\n");
    expect((await request.post(`${url}/toggle-block`, { data: { address: id } })).ok()).toBeTruthy();
    await rejected(apiKey, old);
    expect((await request.post(`${url}/toggle-block`, { data: { address: id } })).ok()).toBeTruthy();
    expect(await old.get("check")).toBe("yes");
    r.send("AUTH", id, apiKey); await r.until("+OK");
    const response = await request.post(`${url}/reissue-key`, { data: { address: id } });
    expect(response.ok()).toBeTruthy();
    const fresh = (await response.json()).apiKey;
    await rejected(apiKey, old);
    const renewed = await grpc(fresh);
    try {
      r.send("AUTH", id, fresh); await r.until("+OK");
      expect(await renewed.get("check")).toBe("yes");
      await unregister(request, id);
      await rejected(fresh, renewed);
    } finally { await renewed.close(); }
  } finally {
    r.close(); await old.close(); await unregister(request, id);
  }
});
