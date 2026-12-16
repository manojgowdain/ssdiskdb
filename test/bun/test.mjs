// Bun: the npm package over gRPC and HTTP, plus embedded mode.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import SSDiskDB, { connect } from "@manojgowdain/ssdiskdb";
import { loadEnv, createReporter, dataChecks, remoteChecks } from "../node/suite.mjs";

const env = loadEnv();
const r = createReporter(`bun ${Bun.version}`);
for (const [label, url] of [["grpc", env.SSDISKDB_GRPC_URL], ["http", env.SSDISKDB_URL]]) {
  const db = await connect(url);
  await dataChecks(db, r, label, `bun-${label}:`);
  await db.close();
}
await remoteChecks(connect, env, r, "remote", "bun:");
// Embedded mode is not a server check: conformance/run.mjs sets SSDISKDB_EMBEDDED=0 to skip it.
if (env.SSDISKDB_EMBEDDED !== "0") await r.check("embedded: not supported in Bun (documented), fails with a clear error", async () => {
  let msg = "";
  try {
    const folder = mkdtempSync(join(tmpdir(), "ssdiskdb-bun-"));
    const db = new SSDiskDB(folder);
    await db.set("k", 1);
    await db.close();
    rmSync(folder, { recursive: true, force: true });
  } catch (err) {
    msg = String(err?.message);
  }
  r.truthy(msg.length > 0, "embedded mode unexpectedly worked in Bun; the docs say it does not");
});
await r.check("Bun RedisClient: reads native key, set/get", async () => {
  const { RedisClient } = await import("bun");
  const db = await connect(env.SSDISKDB_URL);
  await db.set("bun:shared", "hello");
  const redis = new RedisClient(env.REDIS_URL);
  r.eq(await redis.get("bun:shared"), "hello");
  await redis.set("bun:rc", "v");
  r.eq(await db.get("bun:rc"), "v");
  await redis.del("bun:rc");
  redis.close();
  await db.del("bun:shared");
  await db.close();
});
process.exit(r.report() ? 0 : 1);
