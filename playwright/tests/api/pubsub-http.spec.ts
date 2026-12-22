// Pub/Sub over HTTP: publish, Server-Sent Events, request/reply (step 12.1e/f).
import { test, expect } from "@playwright/test";
import { appHeaders, stack } from "../../lib/env.ts";

test.use({ baseURL: stack().engine.http });

/** Opens GET /v1/subscribe as an event stream and collects `event: message` payloads. */
async function subscribe(subject: string) {
  const controller = new AbortController();
  const response = await fetch(`${stack().engine.http}/v1/subscribe?subject=${encodeURIComponent(subject)}`, {
    headers: { ...appHeaders(), Accept: "text/event-stream" }, signal: controller.signal,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const messages: Array<Record<string, unknown>> = [];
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
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
          if (event === "message" && data) messages.push(JSON.parse(data));
        }
      }
    } catch { /* aborted */ }
  })();
  return { messages, close: async () => { controller.abort(); await pump; } };
}

test("a published message reaches an SSE subscriber, wildcards included", async ({ request }) => {
  const exact = await subscribe("e2e.orders.created");
  const wild = await subscribe("e2e.orders.*");
  try {
    await expect.poll(async () => {
      const r = await request.post("/v1/publish", { headers: appHeaders(), data: { subject: "e2e.orders.created", message: "order-1" } });
      expect(r.ok(), await r.text()).toBeTruthy();
      return (await r.json()).receivers;
    }, { message: "both subscriptions registered" }).toBeGreaterThanOrEqual(2);
    await expect.poll(() => exact.messages.length).toBeGreaterThan(0);
    await expect.poll(() => wild.messages.length).toBeGreaterThan(0);
    expect(JSON.stringify(exact.messages[0])).toContain("order-1");
  } finally {
    await exact.close(); await wild.close();
  }
});

test("publishing to nobody reports zero receivers", async ({ request }) => {
  const r = await request.post("/v1/publish", { headers: appHeaders(), data: { subject: "e2e.nobody.listens", message: "x" } });
  expect(r.ok()).toBeTruthy();
  expect((await r.json()).receivers).toBe(0);
});

test("request without a responder answers 503", async ({ request }) => {
  const r = await request.post("/v1/request", { headers: appHeaders(), data: { subject: "e2e.no.responder", message: "ping", timeoutMs: 500 } });
  expect(r.status()).toBe(503);
});

test("request/reply: a subscriber answers on the reply subject", async ({ request }) => {
  const service = await subscribe("e2e.echo");
  try {
    const pending = request.post("/v1/request", { headers: appHeaders(), data: { subject: "e2e.echo", message: "ping", timeoutMs: 5000 } });
    await expect.poll(() => service.messages.length).toBeGreaterThan(0);
    const replyTo = String(service.messages[0].replyTo ?? "");
    expect(replyTo).toMatch(/^_INBOX\./);
    const answered = await request.post("/v1/publish", { headers: appHeaders(), data: { subject: replyTo, message: "pong" } });
    expect(answered.ok()).toBeTruthy();
    const reply = await pending;
    expect(reply.ok(), await reply.text()).toBeTruthy();
    expect(JSON.stringify(await reply.json())).toContain("pong");
  } finally {
    await service.close();
  }
});

test("an invalid subject is a 400", async ({ request }) => {
  const r = await request.post("/v1/publish", { headers: appHeaders(), data: { subject: "bad..subject", message: "x" } });
  expect(r.status()).toBe(400);
});
