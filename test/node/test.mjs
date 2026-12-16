// Node.js: the npm package in embedded, gRPC and HTTP modes, plus node-redis and ioredis.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import SSDiskDB, { connect } from "@manojgowdain/ssdiskdb";
import { createClient } from "redis";
import Redis from "ioredis";
import { loadEnv, createReporter, dataChecks, remoteChecks } from "./suite.mjs";

const env = loadEnv();
const r = createReporter(`node ${process.version}`);

// Embedded: a private folder, opened in this process. Not a server check: conformance/run.mjs sets
// SSDISKDB_EMBEDDED=0 to skip it.
if (env.SSDISKDB_EMBEDDED !== "0") {
  const folder = mkdtempSync(join(tmpdir(), "ssdiskdb-e2e-"));
  const local = new SSDiskDB(folder);
  await dataChecks(local, r, "embedded", "node:");
  await r.check("embedded: pub/sub", async () => {
    const got = new Promise((resolve) => local.subscribe("news", resolve));
    await local.publish("news", "hello");
    r.eq(await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3000))]), "hello");
  });
  await r.check("embedded: startRespServer + node-redis", async () => {
    const address = await local.startRespServer({ host: "127.0.0.1", port: 0 });
    const redis = createClient({ url: `redis://${address}` });
    await redis.connect();
    await redis.set("resp:k", "v");
    r.eq(await local.get("resp:k"), "v");
    await redis.quit();
  });
  await local.close();
  rmSync(folder, { recursive: true, force: true });
}

// Remote over gRPC and HTTP RPC.
for (const [label, url] of [["grpc", env.SSDISKDB_GRPC_URL], ["http", env.SSDISKDB_URL]]) {
  const db = await connect(url);
  await dataChecks(db, r, label, `node-${label}:`);
  await db.close();
}
await remoteChecks(connect, env, r, "remote", "node:");

// Cross-client: native gRPC write, node-redis and ioredis read the same key.
const grpc = await connect(env.SSDISKDB_GRPC_URL);
await grpc.set("node:shared", "hello");
await r.check("node-redis: reads native key, set EX, hash, MULTI, pub/sub", async () => {
  const redis = createClient({ url: env.REDIS_URL });
  await redis.connect();
  r.eq(await redis.get("node:shared"), "hello");
  await redis.set("node:nr", "Ada", { EX: 3600 });
  r.truthy((await redis.ttl("node:nr")) > 0);
  await redis.hSet("node:nrh", { a: "1" });
  r.eq(await redis.hGetAll("node:nrh"), { a: "1" });
  r.eq(await redis.multi().incr("node:nrc").incr("node:nrc").exec(), [1, 2]);
  const sub = redis.duplicate();
  await sub.connect();
  const msg = new Promise((resolve) => sub.subscribe("node:ch", resolve));
  await new Promise((res) => setTimeout(res, 100));
  await redis.publish("node:ch", "hi");
  r.eq(await msg, "hi");
  await sub.quit();
  await redis.del(["node:nr", "node:nrh", "node:nrc"]);
  await redis.quit();
});
await r.check("ioredis: reads native key, pipeline, scanStream", async () => {
  const redis = new Redis(env.REDIS_URL, { lazyConnect: true });
  await redis.connect();
  r.eq(await redis.get("node:shared"), "hello");
  const res = await redis.pipeline().set("node:io", "1", "EX", 60).incr("node:io").exec();
  r.eq(res.map(([e, v]) => v), ["OK", 2]);
  const keys = [];
  for await (const batch of redis.scanStream({ match: "node:*" })) keys.push(...batch);
  r.truthy(keys.includes("node:io"), `scanStream missed node:io: ${keys}`);
  await redis.del("node:io");
  redis.disconnect();
});
await r.check("redis: wrong API key gets WRONGPASS", async () => {
  const redis = createClient({ url: env.REDIS_URL.replace("ssdb_", "ssdb_wrong"), socket: { reconnectStrategy: false } });
  redis.on("error", () => {});
  let msg = "";
  try {
    await redis.connect();
    await redis.ping();
  } catch (err) {
    msg = String(err?.message);
  }
  r.truthy(msg.includes("WRONGPASS"), `expected WRONGPASS, got "${msg}"`);
  try { await redis.disconnect(); } catch {}
});
await grpc.del("node:shared");
await grpc.close();

process.exit(r.report() ? 0 : 1);
