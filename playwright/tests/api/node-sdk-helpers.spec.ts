// The Node SDK's 1.0 helpers against the real engine (step 12.9): queues with
// process(), topics with consume(), withLock, leader election and pub/sub,
// over both transports. Needs the SDK built (cd node-sdk && npm run build).
import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stack } from "../../lib/env.ts";

const here = fileURLToPath(import.meta.url);
const dist = join(dirname(here), "..", "..", "..", "node-sdk", "dist", "cjs", "index.js");
const sdk = existsSync(dist) ? createRequire(here)(dist) : undefined;

for (const transport of ["grpc", "http"] as const) {
  test.describe(`Node SDK over ${transport}`, () => {
    test.skip(!sdk, "node-sdk is not built");
    let db: any;
    test.beforeAll(async () => {
      const { app, engine } = stack();
      const host = transport === "grpc" ? engine.grpc : engine.http.replace("http://", "");
      db = await sdk.connect(`ssdiskdb://${app.apiKey}@${host}/${app.serverId}`, transport === "http" ? { type: "http" } : {});
    });
    test.afterAll(async () => { await db?.close(); });

    test("queue: process() acks results and retries failures into the dead list", async () => {
      const queue = db.queue(`sdk-q-${transport}-${Date.now()}`);
      await queue.add({ n: 1 });
      await queue.add({ n: 2, fail: true }, { attempts: 2 });
      const seen: number[] = [];
      const worker = queue.process(async (job: any) => {
        seen.push(job.data.n);
        if (job.data.fail) throw new Error("boom");
        return { doubled: job.data.n * 2 };
      }, { concurrency: 2, block: 200 });
      await expect.poll(async () => (await queue.counts()).dead, { timeout: 10_000 }).toBe(1);
      await worker.stop();
      const [done] = await queue.list("completed");
      expect(done).toMatchObject({ result: { doubled: 2 }, state: "completed" });
      const [dead] = await queue.list("dead");
      expect(dead).toMatchObject({ error: "boom", attemptsMade: 2 });
      expect(seen.filter((n) => n === 2)).toHaveLength(2);
      await queue.delete();
    });

    test("topic: consume() reads a group and acks; replay reads from a time", async () => {
      const topic = db.topic(`sdk-t-${transport}-${Date.now()}`);
      const group = topic.group("billing");
      expect(await group.create("$")).toBe(true);
      expect(await group.create("$")).toBe(false);
      const got: number[] = [];
      const consumer = group.consume((entry: any) => { got.push(entry.fields.n); }, { block: 200 });
      const first = await topic.publish({ n: 1 });
      await topic.publish({ n: 2 });
      await expect.poll(() => got.length, { timeout: 10_000 }).toBe(2);
      await consumer.stop();
      expect((await group.pending()).count).toBe(0);
      const since = Number(first.split("-")[0]) + 1;
      await new Promise((r) => setTimeout(r, 5));
      await topic.publish({ n: 3 });
      expect((await topic.replay(since)).map((e: any) => e.fields.n)).toContain(3);
      expect(await topic.length()).toBe(3);
    });

    test("locks: withLock serializes work, fencing tokens increase; one leader", async () => {
      const name = `sdk-lock-${transport}-${Date.now()}`;
      const order: string[] = [];
      const run = (who: string) => db.withLock(name, async (lease: any) => {
        order.push(`${who}+${lease.token}`);
        await new Promise((r) => setTimeout(r, 100));
        order.push(`${who}-`);
      }, { ttl: 2000, wait: 5000 });
      await Promise.all([run("a"), run("b")]);
      expect(order[1]).toMatch(/-$/); // the second holder started only after the first finished
      const tokens = order.filter((o) => o.includes("+")).map((o) => Number(o.split("+")[1]));
      expect(tokens[1]).toBeGreaterThan(tokens[0]);

      const group = `sdk-leader-${transport}-${Date.now()}`;
      const one = db.electLeader(group, { candidate: "one", ttl: 1500 });
      await expect.poll(() => one.isLeader).toBe(true);
      const two = db.electLeader(group, { candidate: "two", ttl: 1500 });
      await new Promise((r) => setTimeout(r, 700));
      expect(two.isLeader).toBe(false);
      await one.stop();
      await expect.poll(() => two.isLeader, { timeout: 5_000 }).toBe(true);
      await two.stop();
    });

    test("pub/sub: subscribe, publish, request/reply", async () => {
      const subject = `sdk.${transport}.${Date.now()}`;
      const messages: string[] = [];
      const subscription = await db.subscribe(`${subject}.*`, (message: string) => messages.push(message));
      expect(await db.publish(`${subject}.a`, "hello")).toBe(1);
      await expect.poll(() => messages).toEqual(["hello"]);
      subscription.unsubscribe();

      const responder = await db.subscribe(`${subject}.rpc`, (message: string, _s: string, replyTo?: string) => {
        if (replyTo) void db.publish(replyTo, message.toUpperCase());
      });
      expect(await db.request(`${subject}.rpc`, "ping", { timeoutMs: 3000 })).toBe("PING");
      responder.unsubscribe();
    });
  });
}
