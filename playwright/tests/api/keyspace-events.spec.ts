// Keyspace events (step 12.7): turned on with CONFIG SET over the Redis
// protocol, delivered to the app's own namespace as pub/sub messages that an
// SSE subscriber receives when the native API writes.
import { test, expect } from "@playwright/test";
import { connect } from "node:net";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

/** Sends one RESP command on a new connection and returns the raw reply. */
function resp(...parts: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(stack().engine.resp, "127.0.0.1");
    let reply = "";
    socket.on("data", (chunk) => {
      reply += chunk.toString();
      if (reply.endsWith("\r\n")) { socket.end(); resolve(reply); }
    });
    socket.on("error", reject);
    const body = parts.map((p) => `$${Buffer.byteLength(p)}\r\n${p}\r\n`).join("");
    socket.write(`*${parts.length}\r\n${body}`);
  });
}

async function subscribe(subject: string) {
  const controller = new AbortController();
  const response = await fetch(`${stack().engine.http}/v1/subscribe?subject=${encodeURIComponent(subject)}`, {
    headers: { ...appHeaders(), Accept: "text/event-stream" }, signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const messages: string[] = [];
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          if (/^event: message$/m.test(block)) messages.push(block);
        }
      }
    } catch { /* aborted */ }
  })();
  return { messages, close: async () => { controller.abort(); await pump; } };
}

test.afterAll(async () => { await resp("CONFIG", "SET", "notify-keyspace-events", ""); });

test("CONFIG SET turns keyspace events on; native writes publish them", async ({ request }) => {
  expect(await resp("CONFIG", "SET", "notify-keyspace-events", "KQ")).toContain("-ERR");
  expect(await resp("CONFIG", "SET", "notify-keyspace-events", "KEA")).toBe("+OK\r\n");
  const key = `e2e-ks-${Date.now()}`;
  const keyspace = await subscribe(`__keyspace@0__:${key}`);
  const keyevent = await subscribe("__keyevent@0__:del");
  try {
    await expect.poll(async () => {
      const r = await request.post("/v1/set", { headers: appHeaders(), data: [key, "v"] });
      expect(r.status()).toBe(200);
      return keyspace.messages.length;
    }, { message: "the subscription sees a set event" }).toBeGreaterThan(0);
    expect(keyspace.messages[0]).toContain("set");
    await request.post("/v1/del", { headers: appHeaders(), data: [key] });
    await expect.poll(() => keyevent.messages.some((m) => m.includes(key))).toBe(true);
    // Deleting a key that does not exist publishes nothing.
    const before = keyevent.messages.length;
    await request.post("/v1/del", { headers: appHeaders(), data: [`${key}-missing`] });
    await request.post("/v1/del", { headers: appHeaders(), data: [key] });
    await new Promise((r) => setTimeout(r, 300));
    expect(keyevent.messages.length).toBe(before);
  } finally {
    await keyspace.close(); await keyevent.close();
  }
});
