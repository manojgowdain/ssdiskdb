// MULTI/EXEC and WATCH over the Redis protocol (step 12.8): the queued
// commands see each other's writes and are committed together; a WATCHed key
// changed by anyone (another Redis client or the HTTP API) makes EXEC return
// null and write nothing.
import { test, expect } from "@playwright/test";
import { connect, type Socket } from "node:net";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

/** A RESP connection that sends commands and waits for text in the replies. */
async function redis() {
  const socket: Socket = connect(stack().engine.resp, "127.0.0.1");
  await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
  let received = "";
  socket.on("data", (chunk) => { received += chunk.toString(); });
  const send = (...parts: string[]) => {
    const body = parts.map((p) => `$${Buffer.byteLength(p)}\r\n${p}\r\n`).join("");
    socket.write(`*${parts.length}\r\n${body}`);
  };
  /** Waits until `text` has arrived, then returns everything received and clears it. */
  const until = async (text: string) => {
    await expect.poll(() => received.includes(text), { message: `waiting for ${JSON.stringify(text)} in ${JSON.stringify(received)}` }).toBe(true);
    const all = received; received = ""; return all;
  };
  return { send, until, close: () => socket.end() };
}

test("INFO says that this is not a cluster (Redis libraries ask before they connect)", async () => {
  const c = await redis();
  try {
    c.send("INFO", "cluster");
    await c.until("# Cluster\r\ncluster_enabled:0\r\n");
  } finally { c.close(); }
});

test("EXEC runs the queue in order and each command sees the ones before", async () => {
  const c = await redis();
  const key = `e2e-tx-${Date.now()}`;
  try {
    c.send("MULTI"); c.send("SET", key, "1"); c.send("INCR", key); c.send("INCRBY", key, "5"); c.send("GET", key);
    c.send("EXEC");
    expect(await c.until("$1\r\n7\r\n")).toContain("*4\r\n+OK\r\n:2\r\n:7\r\n$1\r\n7\r\n");
  } finally { c.close(); }
});

test("a WATCHed key changed through the HTTP API aborts EXEC with nothing written", async ({ request }) => {
  const c = await redis();
  const key = `e2e-watch-${Date.now()}`;
  try {
    // Sign in as the app, so RESP and the HTTP API share its namespace.
    c.send("AUTH", stack().app.serverId, stack().app.apiKey); await c.until("+OK");
    c.send("SET", key, "start"); await c.until("+OK");
    c.send("WATCH", key); await c.until("+OK");
    const r = await request.post("/v1/set", { headers: appHeaders(), data: [key, "theirs"] });
    expect(r.status(), await r.text()).toBe(200);
    c.send("MULTI"); c.send("SET", key, "mine"); c.send("SET", `${key}-side`, "x");
    c.send("EXEC");
    await c.until("*-1\r\n");
    c.send("MGET", key, `${key}-side`);
    expect(await c.until("$-1\r\n")).toContain("$6\r\ntheirs\r\n");
  } finally { c.close(); }
});
