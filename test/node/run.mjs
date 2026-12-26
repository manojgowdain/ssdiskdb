// node --env-file=../.env run.mjs   (or through conformance/run.mjs, which sets the variables)
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import SSDiskDB, { connect } from "@manojgowdain/ssdiskdb";
import { createClient } from "redis";
import Redis from "ioredis";
import { run, cleanup, summarize } from "../shared/suite.mjs";

const E = process.env;
const { SSDISKDB_API_KEY: KEY, SSDISKDB_SERVER_ID: SID } = E;
const GRPC = E.SSDISKDB_GRPC_URL || `ssdiskdb+grpc://${KEY}@127.0.0.1:8972/${SID}`;
const HTTP = E.SSDISKDB_URL || `ssdiskdb://${KEY}@127.0.0.1:8971/${SID}`;
const withKey = (uri, key) => uri.replace(KEY, key);
const withServer = (uri, id) => uri.replace(new RegExp(`/${SID}$`), `/${id}`);
const all = {};
let failures = 0;

async function mode(name, open) {
  const p = `e2e:${name}:`;
  let db;
  try {
    db = await open();
    const results = await run(db, p);
    results.push({ feature: "cleanup", ...(await cleanup(db, p).then((r) => ({ ok: r.remaining === 0, detail: JSON.stringify(r) })).catch((e) => ({ ok: false, detail: e.message }))) });
    all[name] = results;
    failures += summarize(name, results);
  } catch (e) {
    all[name] = [{ feature: "connect", ok: false, detail: `${e.name}: ${e.message}` }];
    failures += summarize(name, all[name]);
  } finally {
    await db?.close().catch(() => {});
  }
}

// 1. Embedded, through the 0.5 default export (`new SSDiskDB(path)`), and connect(path)
//    Not a server check: conformance/run.mjs sets SSDISKDB_EMBEDDED=0 to skip it.
if (E.SSDISKDB_EMBEDDED !== "0") {
  const dir = mkdtempSync(join(tmpdir(), "ssdiskdb-e2e-"));
  await mode("node-embedded-class", async () => new SSDiskDB(join(dir, "a")));
  await mode("node-embedded-connect", () => connect(join(dir, "b")));
  rmSync(dir, { recursive: true, force: true });
}

// 2. gRPC URI and options form
await mode("node-grpc", () => connect(GRPC));
// 3. legacy HTTP URI
await mode("node-http", () => connect(HTTP));

// 4. Bad credentials must fail
{
  const results = [];
  for (const [label, uri] of [
    ["grpc wrong key", withKey(GRPC, "wrongkey")],
    ["http wrong key", withKey(HTTP, "wrongkey")],
    ["grpc unknown server id", withServer(GRPC, "not-registered")],
  ]) {
    let db;
    try {
      db = await connect(uri);
      await db.set("e2e:should-not:x", 1);
      results.push({ feature: label, ok: false, detail: "write succeeded with bad credentials" });
    } catch (e) {
      results.push({ feature: label, ok: true, detail: `rejected: ${String(e.message).slice(0, 100)}` });
    } finally { await db?.close().catch(() => {}); }
  }
  all["node-auth"] = results;
  failures += summarize("node-auth", results);
}

// 5. Redis libraries, signed in as the server ID (shares the namespace)
const redisUrl = E.SSDISKDB_REDIS_URL || `redis://${SID}:${KEY}@127.0.0.1:6379`;

async function redisSuite(name, cmd) {
  const p = `e2e:${name}:`;
  const r = [];
  const t = async (feature, fn) => {
    try { const d = await fn(); r.push({ feature, ok: d === true, detail: d === true ? "" : String(d) }); }
    catch (e) { r.push({ feature, ok: false, detail: `threw: ${e.message}` }); }
  };
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b) ? true : `expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`;
  await t("ping", async () => eq(await cmd("PING"), "PONG"));
  await t("set/get", async () => { await cmd("SET", `${p}s`, "v"); return eq(await cmd("GET", `${p}s`), "v"); });
  await t("ttl seconds", async () => { await cmd("SET", `${p}t`, "v", "EX", "100"); const x = Number(await cmd("TTL", `${p}t`)); return x > 90 && x <= 100 ? true : `TTL=${x}`; });
  await t("pttl ms", async () => { const x = Number(await cmd("PTTL", `${p}t`)); return x > 90000 ? true : `PTTL=${x}`; });
  await t("incr", async () => { await cmd("INCR", `${p}c`); return eq(Number(await cmd("INCRBY", `${p}c`, "4")), 5); });
  await t("hash", async () => { await cmd("HSET", `${p}h`, "a", "1", "b", "2"); return eq(Number(await cmd("HLEN", `${p}h`)), 2); });
  await t("list", async () => { await cmd("RPUSH", `${p}l`, "a", "b"); return eq(await cmd("LRANGE", `${p}l`, "0", "-1"), ["a", "b"]); });
  await t("set", async () => { await cmd("SADD", `${p}st`, "a", "b"); return eq(Number(await cmd("SCARD", `${p}st`)), 2); });
  await t("zset", async () => { await cmd("ZADD", `${p}z`, "1", "a", "2", "b"); return eq(await cmd("ZRANGE", `${p}z`, "0", "-1"), ["a", "b"]); });
  await t("multi/exec", async () => { const x = await cmd("__MULTI__", p); return x; });
  await t("scan", async () => { const [, keys] = await cmd("SCAN", "0", "MATCH", `${p}*`, "COUNT", "100"); return keys.length >= 6 ? true : `keys=${keys.length}`; });
  await t("unknown cmd error", async () => { try { await cmd("EVAL", "return 1", "0"); return "EVAL succeeded"; } catch (e) { return /unknown command|ERR/i.test(e.message) ? true : e.message; } });
  // Documented difference (https://ssdiskdb.manojgowda.in/docs/resp/#types): no WRONGTYPE, one name holds several types.
  await t("types share name (documented)", async () => { await cmd("LPUSH", `${p}s`, "x"); return eq([await cmd("GET", `${p}s`), await cmd("LRANGE", `${p}s`, "0", "-1")], ["v", ["x"]]); });
  await t("cleanup", async () => { const [, keys] = await cmd("SCAN", "0", "MATCH", `${p}*`, "COUNT", "1000"); if (keys.length) await cmd("DEL", ...keys); const [, left] = await cmd("SCAN", "0", "MATCH", `${p}*`, "COUNT", "1000"); return eq(left.length, 0); });
  return r;
}

// node-redis
{
  const c = createClient({ url: redisUrl });
  try {
    await c.connect();
    const cmd = async (...a) => {
      if (a[0] === "__MULTI__") { const res = await c.multi().set(`${a[1]}m1`, "x").incr(`${a[1]}m2`).exec(); return JSON.stringify(res) === JSON.stringify(["OK", 1]) ? true : JSON.stringify(res); }
      return c.sendCommand(a.map(String));
    };
    all["node-redis"] = await redisSuite("node-redis", cmd);
  } catch (e) { all["node-redis"] = [{ feature: "connect", ok: false, detail: e.message }]; }
  finally { await c.quit().catch(() => {}); }
  failures += summarize("node-redis", all["node-redis"]);
}
// ioredis
{
  const c = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await c.connect();
    const cmd = async (...a) => {
      if (a[0] === "__MULTI__") { const res = await c.multi().set(`${a[1]}m1`, "x").incr(`${a[1]}m2`).exec(); return JSON.stringify(res) === JSON.stringify([[null, "OK"], [null, 1]]) ? true : JSON.stringify(res); }
      return c.call(...a.map(String));
    };
    all["ioredis"] = await redisSuite("ioredis", cmd);
  } catch (e) { all["ioredis"] = [{ feature: "connect", ok: false, detail: e.message }]; }
  finally { c.disconnect(); }
  failures += summarize("ioredis", all["ioredis"]);
}

writeFileSync(new URL("../results/node.json", import.meta.url), JSON.stringify(all, null, 2));
console.log(`\nnode: ${failures} failing feature(s)`);
process.exit(failures ? 1 : 0);
