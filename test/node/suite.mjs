// Runtime-agnostic checks for the SSDiskDB JS client. Used by Node, Bun and Deno.
// Each runner passes in its own `connect` (npm package or JSR module).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** Reads test/.env if it exists; variables already in the environment win (conformance/run.mjs sets them). */
export function loadEnv() {
  const env = {};
  let text = "";
  try { text = readFileSync(join(here, "..", ".env"), "utf8"); } catch {}
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  for (const [k, v] of Object.entries(process.env)) {
    if ((k.startsWith("SSDISKDB_") || k === "REDIS_URL") && v) env[k] = v;
  }
  return env;
}

export function createReporter(runtime) {
  const results = [];
  const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const eq = (got, want) => {
    if (!deepEqual(got, want)) throw new Error(`expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  };
  const truthy = (v, msg) => {
    if (!v) throw new Error(msg ?? `expected truthy, got ${JSON.stringify(v)}`);
  };
  async function check(name, fn) {
    try {
      await fn();
      results.push({ ok: true, name });
      if (process.env.E2E_VERBOSE) console.error(`  ok ${name}`);
    } catch (err) {
      results.push({ ok: false, name, why: err?.message ?? String(err) });
      if (process.env.E2E_VERBOSE) console.error(`  FAIL ${name}: ${err?.message}`);
    }
  }
  function report() {
    const failed = results.filter((r) => !r.ok);
    for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.why ? "  -- " + r.why : ""}`);
    console.log(`\n${runtime}: ${results.length - failed.length}/${results.length} passed`);
    return failed.length === 0;
  }
  return { check, eq, truthy, report };
}

/** Data-type checks against one client. `label` prefixes each check name; `P` is the key prefix. */
export async function dataChecks(db, { check, eq, truthy }, label, P) {
  const c = (name, fn) => check(`${label}: ${name}`, fn);
  await c("set/get object", async () => {
    await db.set(P + "user", { name: "Asha", n: 1 });
    eq(await db.get(P + "user"), { name: "Asha", n: 1 });
  });
  await c("missing key is undefined", async () => eq(await db.get(P + "missing"), undefined));
  await c("nx refuses existing (returns 0)", async () => {
    eq(await db.set(P + "user", 1, { nx: true }), 0);
    eq(await db.get(P + "user"), { name: "Asha", n: 1 });
  });
  await c("mset/mget", async () => {
    await db.mset([[P + "a", 1], [P + "b", "two"]]);
    const got = await db.mget([P + "a", P + "b", P + "nope"]);
    eq(got.slice(0, 2), [1, "two"]);
    truthy(got[2] === undefined || got[2] === null, `missing in mget should be empty, got ${got[2]}`);
  });
  await c("ttl in ms, persist, missing -2", async () => {
    await db.set(P + "t", "x", { ttl: 60_000 });
    const t = await db.ttl(P + "t");
    truthy(t > 0 && t <= 60_000, `ttl out of range: ${t}`);
    await db.persist(P + "t");
    eq(await db.ttl(P + "t"), -1);
    eq(await db.ttl(P + "missing"), -2);
  });
  await c("key actually expires", async () => {
    await db.set(P + "short", 1, { ttl: 300 });
    await new Promise((r) => setTimeout(r, 1200));
    eq(await db.get(P + "short"), undefined);
  });
  await c("incr/decr", async () => {
    eq(await db.incr(P + "views"), 1);
    eq(await db.incr(P + "views", 5), 6);
    eq(await db.decr(P + "views"), 5);
  });
  await c("hashes", async () => {
    await db.hset(P + "h", "f", "v");
    await db.hset(P + "h", "n", 2);
    eq(await db.hgetall(P + "h"), { f: "v", n: 2 });
    eq(await db.hincrby(P + "h", "n", 3), 5);
  });
  await c("lists", async () => {
    eq(await db.rpush(P + "l", ["a", "b", "c"]), 3);
    eq(await db.lrange(P + "l", 0, -1), ["a", "b", "c"]);
    eq(await db.lpop(P + "l"), "a");
  });
  await c("sets", async () => {
    eq(await db.sadd(P + "s", ["x", "y", "x"]), 2);
    eq((await db.smembers(P + "s")).sort(), ["x", "y"]);
    eq(await db.sismember(P + "s", "x"), true);
  });
  await c("sorted sets", async () => {
    await db.zset(P + "z", "a", 1);
    await db.zset(P + "z", "b", 3);
    await db.zset(P + "z", "c", 2);
    eq(await db.zrevrange(P + "z", 0, 1, { withScores: true }), [{ member: "b", score: 3 }, { member: "c", score: 2 }]);
    eq(await db.zrangebyscore(P + "z", 1, 2), ["a", "c"]);
    eq(await db.zincrby(P + "z", "a", 10), 11);
    eq(await db.zrevrank(P + "z", "a"), 0);
  });
  await c("json path", async () => {
    await db.jsonset(P + "j", { u: { name: "Ada" } });
    eq(await db.jsonget(P + "j", "$.u.name"), "Ada");
  });
  await c("streams", async () => {
    truthy(await db.xadd(P + "x", { e: "click" }));
    eq((await db.xrange(P + "x")).length, 1);
  });
  await c("geo", async () => {
    eq(await db.geoadd(P + "g", [{ longitude: 77.59, latitude: 12.97, member: "blr" }, { longitude: 72.87, latitude: 19.07, member: "bom" }]), 2);
    eq(await db.geosearch(P + "g", 77.6, 12.97, 50, "km"), ["blr"]);
  });
  await c("bitmaps", async () => {
    await db.setbit(P + "bits", 7, 1);
    await db.setbit(P + "bits", 9, 1);
    eq(await db.bitcount(P + "bits"), 2);
  });
  await c("atomic + cas", async () => {
    eq((await db.atomic({ checks: [{ key: P + "acct", exists: false }], operations: [{ type: "set", key: P + "acct", value: 100 }] })).ok, true);
    eq((await db.atomic({ checks: [{ key: P + "acct", equals: 999 }], operations: [{ type: "set", key: P + "acct", value: 0 }] })).ok, false);
    eq(await db.get(P + "acct"), 100);
    eq(await db.cas(P + "acct", 100, 90), true);
    eq(await db.cas(P + "acct", 100, 80), false);
  });
  await c("scanKeys match", async () => {
    const { keys } = await db.scanKeys({ match: P + "*", count: 1000 });
    truthy(keys.length >= 10, `expected >=10 keys, got ${keys.length}`);
  });
  await c("incr on text rejects", async () => {
    let threw = false;
    try {
      await db.incr(P + "b");
    } catch {
      threw = true;
    }
    truthy(threw, "incr on a string value should throw");
  });
  for (const k of await db.keys(P + "*")) await db.del(k);
}

/** Remote-only checks: shared keyspace and isolation between server IDs, bad key refused. */
export async function remoteChecks(connect, env, { check, eq, truthy }, label, P) {
  if (!env.SSDISKDB_OTHER_URL) console.error(`${label}: SSDISKDB_OTHER_URL not set, isolation check skipped`);
  else await check(`${label}: other server ID cannot see key`, async () => {
    const a = await connect(env.SSDISKDB_URL);
    const b = await connect(env.SSDISKDB_OTHER_URL);
    try {
      await a.set(P + "iso", "mine");
      eq(await b.get(P + "iso"), undefined);
      await a.del(P + "iso");
    } finally {
      await a.close();
      await b.close();
    }
  });
  await check(`${label}: wrong API key is refused`, async () => {
    let threw = false;
    try {
      const bad = await connect(env.SSDISKDB_URL.replace("ssdb_", "ssdb_wrong"));
      await bad.get("x");
      await bad.close();
    } catch {
      threw = true;
    }
    truthy(threw, "wrong API key should be refused");
  });
}
