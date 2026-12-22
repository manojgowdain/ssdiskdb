// Step 13.2: per-key scopes. An admin limits what one API key may do
// (permissions read/write/publish/subscribe and key patterns) through the
// dashboard; the engine applies it at once on HTTP and the Redis protocol.
import { test, expect, type APIRequestContext } from "@playwright/test";
import { connect, type Socket } from "node:net";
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

async function setScopes(request: APIRequestContext, scopes: unknown) {
  const response = await request.post(`${stack().dashboard.url}/api/servers/scopes`, { data: { address: ID, scopes } });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function unregister(request: APIRequestContext) {
  await request.fetch(`${stack().dashboard.url}/api/servers`, { method: "DELETE", data: { address: ID } });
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
