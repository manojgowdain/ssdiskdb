// Runtime-agnostic SSDiskDB feature suite for the JS client (Node, Bun, Deno).
// run(db, prefix) -> [{ feature, ok, detail }]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

class Check {
  constructor() { this.failures = []; }
  eq(label, actual, expected) {
    if (!deepEqual(actual, expected)) {
      this.failures.push(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  ok(label, cond, actual) {
    if (!cond) this.failures.push(`${label}: got ${JSON.stringify(actual)}`);
  }
  async throws(label, fn) {
    try {
      const v = await fn();
      this.failures.push(`${label}: expected an error, got ${JSON.stringify(v)}`);
    } catch (e) {
      return e;
    }
  }
}

export async function run(db, p, { skip = [] } = {}) {
  const results = [];
  const t = async (feature, fn) => {
    if (skip.includes(feature)) { results.push({ feature, ok: null, detail: "skipped" }); return; }
    const c = new Check();
    try {
      await fn(c);
      results.push({ feature, ok: c.failures.length === 0, detail: c.failures.join("; ") });
    } catch (e) {
      results.push({ feature, ok: false, detail: `threw: ${e?.name}: ${e?.message}` });
    }
  };

  await t("strings_ttl", async (c) => {
    c.eq("set", await db.set(`${p}s1`, "hello"), 1);
    c.eq("get", await db.get(`${p}s1`), "hello");
    c.eq("set obj", await db.set(`${p}obj`, { a: 1, b: [true, null] }), 1);
    c.eq("get obj", await db.get(`${p}obj`), { a: 1, b: [true, null] });
    c.eq("get missing", await db.get(`${p}missing`), undefined);
    c.eq("nx skip", await db.set(`${p}s1`, "x", { nx: true }), 0);
    c.eq("xx absent", await db.set(`${p}nope`, "x", { xx: true }), 0);
    c.eq("append", await db.append(`${p}s1`, " world"), 11);
    c.eq("strlen", await db.strlen(`${p}s1`), 11);
    c.eq("exists", await db.exists(`${p}s1`), true);
    c.eq("ttl none", await db.ttl(`${p}s1`), -1);
    c.eq("ttl missing", await db.ttl(`${p}missing`), -2);
    await db.set(`${p}short`, "v", { ttl: 1200 });
    const tl = await db.ttl(`${p}short`);
    c.ok("ttl remaining", tl > 0 && tl <= 1200, tl);
    c.eq("expire", await db.expire(`${p}s1`, 60_000), true);
    c.ok("ttl after expire", (await db.ttl(`${p}s1`)) > 50_000, await db.ttl(`${p}s1`));
    c.eq("persist", await db.persist(`${p}s1`), true);
    c.eq("ttl after persist", await db.ttl(`${p}s1`), -1);
    await sleep(1500);
    c.eq("expired get", await db.get(`${p}short`), undefined);
    c.eq("expired exists", await db.exists(`${p}short`), false);
    c.eq("expired ttl", await db.ttl(`${p}short`), -2);
    c.eq("mset", await db.mset([[`${p}m1`, 1], { key: `${p}m2`, value: "two", ttl: 60_000 }]), 2);
    c.eq("mget", await db.mget([`${p}m1`, `${p}m2`, `${p}mx`]), [1, "two", undefined]);
    c.eq("type", await db.type(`${p}s1`), "string");
    c.eq("del", await db.del(`${p}obj`), 1);
    c.eq("del missing", await db.del(`${p}obj`), 0);
  });

  await t("counters", async (c) => {
    c.eq("incr new", await db.incr(`${p}cnt`), 1);
    c.eq("incr 4", await db.incr(`${p}cnt`, 4), 5);
    c.eq("decr", await db.decr(`${p}cnt`), 4);
    c.eq("incrby", await db.incrby(`${p}cnt`, 10), 14);
    c.eq("decrby", await db.decrby(`${p}cnt`, 20), -6);
    c.eq("get", await db.get(`${p}cnt`), -6);
  });

  await t("hashes", async (c) => {
    await db.hset(`${p}h`, "name", "Asha");
    c.eq("hget", await db.hget(`${p}h`, "name"), "Asha");
    c.eq("hmset", await db.hmset(`${p}h`, { role: "admin", age: 30 }), 2);
    c.eq("hgetall", await db.hgetall(`${p}h`), { age: 30, name: "Asha", role: "admin" });
    c.eq("hmget", await db.hmget(`${p}h`, ["name", "nope"]), ["Asha", undefined]);
    c.eq("hexists", await db.hexists(`${p}h`, "role"), true);
    c.eq("hlen", await db.hlen(`${p}h`), 3);
    c.eq("hkeys", (await db.hkeys(`${p}h`)).sort(), ["age", "name", "role"]);
    c.eq("hincrby", await db.hincrby(`${p}h`, "age", 2), 32);
    c.eq("hdel", await db.hdel(`${p}h`, "role"), 1);
    c.eq("hdel missing", await db.hdel(`${p}h`, "role"), 0);
    c.eq("type", await db.type(`${p}h`), "hash");
  });

  await t("lists", async (c) => {
    c.eq("rpush", await db.rpush(`${p}l`, ["a", "b", "c"]), 3);
    c.eq("lpush", await db.lpush(`${p}l`, ["z"]), 4);
    c.eq("lrange", await db.lrange(`${p}l`, 0, -1), ["z", "a", "b", "c"]);
    c.eq("llen", await db.llen(`${p}l`), 4);
    c.eq("lindex", await db.lindex(`${p}l`, 1), "a");
    c.eq("lpop", await db.lpop(`${p}l`), "z");
    c.eq("rpop", await db.rpop(`${p}l`), "c");
    c.eq("type", await db.type(`${p}l`), "list");
  });

  await t("sets", async (c) => {
    c.eq("sadd", await db.sadd(`${p}set`, ["x", "y", "x"]), 2);
    c.eq("smembers", (await db.smembers(`${p}set`)).sort(), ["x", "y"]);
    c.eq("sismember", await db.sismember(`${p}set`, "y"), true);
    c.eq("scard", await db.scard(`${p}set`), 2);
    c.eq("srem", await db.srem(`${p}set`, ["x"]), 1);
    c.eq("type", await db.type(`${p}set`), "set");
  });

  await t("sorted_sets", async (c) => {
    await db.zset(`${p}z`, "a", 1);
    await db.zset(`${p}z`, "b", 2);
    await db.zset(`${p}z`, "c", 3);
    c.eq("zget", await db.zget(`${p}z`, "b"), 2);
    c.eq("zrange", await db.zrange(`${p}z`, 0, -1), ["a", "b", "c"]);
    c.eq("zrevrange ws", await db.zrevrange(`${p}z`, 0, 1, { withScores: true }), [{ member: "c", score: 3 }, { member: "b", score: 2 }]);
    c.eq("zrangebyscore", await db.zrangebyscore(`${p}z`, "(1", "+inf"), ["b", "c"]);
    c.eq("zrank", await db.zrank(`${p}z`, "c"), 2);
    c.eq("zrevrank", await db.zrevrank(`${p}z`, "c"), 0);
    c.eq("zcard", await db.zcard(`${p}z`), 3);
    c.eq("zcount", await db.zcount(`${p}z`, 2, 3), 2);
    c.eq("zincrby", await db.zincrby(`${p}z`, "a", 10), 11);
    c.eq("zremrangebyscore", await db.zremrangebyscore(`${p}z`, 0, 2.5), 1);
    c.eq("zdel", await db.zdel(`${p}z`, "c"), 1);
    c.eq("type", await db.type(`${p}z`), "zset");
  });

  await t("json", async (c) => {
    c.eq("jsonset", await db.jsonset(`${p}j`, { user: { name: "Asha", tags: ["a", "b"] } }), true);
    c.eq("jsonget path", await db.jsonget(`${p}j`, "$.user.name"), "Asha");
    await db.jsonset(`${p}j`, "Lin", "$.user.name");
    c.eq("jsonget after set", await db.jsonget(`${p}j`, "$.user.name"), "Lin");
    c.eq("jsondel idx", await db.jsondel(`${p}j`, "$.user.tags.0"), 1);
    c.eq("jsonget whole", await db.jsonget(`${p}j`), { user: { name: "Lin", tags: ["b"] } });
    c.eq("type", await db.type(`${p}j`), "json");
  });

  await t("streams", async (c) => {
    const id1 = await db.xadd(`${p}x`, { event: "a" });
    const id2 = await db.xadd(`${p}x`, { event: "b" });
    c.ok("id format", /^\d+-\d+$/.test(id1), id1);
    const r = await db.xrange(`${p}x`, "-", "+");
    c.eq("xrange", r.map((e) => e.fields.event), ["a", "b"]);
    const rd = await db.xread({ [`${p}x`]: id1 });
    c.eq("xread after id1", rd?.[0]?.entries?.map((e) => e.id), [id2]);
    c.eq("type", await db.type(`${p}x`), "stream");
  });

  await t("geo", async (c) => {
    c.eq("geoadd", await db.geoadd(`${p}g`, [
      { longitude: 77.5946, latitude: 12.9716, member: "bangalore" },
      { longitude: 78.4867, latitude: 17.385, member: "hyderabad" },
    ]), 2);
    const d = await db.geodist(`${p}g`, "bangalore", "hyderabad", "km");
    c.ok("geodist ~500km", d > 480 && d < 520, d);
    c.eq("geosearch", await db.geosearch(`${p}g`, 77.6, 12.97, 50, "km"), ["bangalore"]);
    await c.throws("geoadd bad lat", () => db.geoadd(`${p}g`, [{ longitude: 0, latitude: 89, member: "pole" }]));
  });

  await t("atomic_cas", async (c) => {
    await db.set(`${p}stock`, 5);
    const ok = await db.atomic({
      checks: [{ key: `${p}stock`, equals: 5 }],
      operations: [{ type: "incr", key: `${p}stock`, by: -1 }, { type: "set", key: `${p}order`, value: "reserved" }],
    });
    c.eq("atomic ok", ok.ok, true);
    c.eq("stock", await db.get(`${p}stock`), 4);
    const fail = await db.atomic({
      checks: [{ key: `${p}stock`, equals: 5 }],
      operations: [{ type: "set", key: `${p}order`, value: "SHOULD-NOT" }],
    });
    c.eq("atomic fail", [fail.ok, fail.failedCheck], [false, 0]);
    c.eq("order unchanged", await db.get(`${p}order`), "reserved");
    c.eq("cas match", await db.cas(`${p}ver`, undefined, 1).catch(() => "ERR"), true);
    c.eq("cas 1->2", await db.cas(`${p}ver`, 1, 2), true);
    c.eq("cas stale", await db.cas(`${p}ver`, 1, 3), false);
    c.eq("ver", await db.get(`${p}ver`), 2);
  });

  await t("rate_limit", async (c) => {
    const key = `${p}rl`;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await db.rateLimit(key, { limit: 3, period: 60_000 }));
    c.eq("allowed", results.map((r) => r.allowed), [true, true, true, false]);
    c.eq("remaining", results.map((r) => r.remaining), [2, 1, 0, 0]);
    c.ok("retryAfter", results[3].retryAfter > 0 && results[3].retryAfter <= 20_000, results[3].retryAfter);
    c.eq("type", await db.type(key), "ratelimit");
    await c.throws("limit 0", () => db.rateLimit(key, { limit: 0, period: 1000 }));
  });

  await t("scan", async (c) => {
    for (let i = 0; i < 25; i++) await db.set(`${p}scan:${String(i).padStart(2, "0")}`, i);
    const seen = new Set();
    let cursor = "0", loops = 0;
    do {
      const r = await db.scanKeys({ cursor, match: `${p}scan:*`, count: 10 });
      r.keys.forEach((k) => seen.add(k));
      cursor = r.cursor;
    } while (cursor !== "0" && ++loops < 20);
    c.eq("scanKeys count", seen.size, 25);
    const page = await db.scan({ prefix: `${p}scan:`, limit: 10 });
    c.eq("scan page len", page.entries.length, 10);
    c.ok("scan cursor", typeof page.cursor === "string", page.cursor);
    const ks = await db.keys(`${p}scan:1*`);
    c.eq("keys glob", ks.length, 10);
  });

  await t("errors", async (c) => {
    await db.set(`${p}str`, "abc");
    await c.throws("incr non-int", () => db.incr(`${p}str`));
    c.eq("value unchanged", await db.get(`${p}str`), "abc");
    await c.throws("incr float amount", () => db.incr(`${p}cnt2`, 1.5));
    await c.throws("negative ttl", () => db.set(`${p}neg`, 1, { ttl: -5 }));
    await c.throws("zset NaN", () => db.zset(`${p}z2`, "m", Number.NaN));
    await c.throws("json __proto__", () => db.jsonget(`${p}j`, "$.__proto__"));
    await c.throws("bad stream id", () => db.xadd(`${p}x2`, { a: 1 }, "not-an-id"));
  });

  return results;
}

export async function cleanup(db, p) {
  let n = 0;
  const keys = await db.keys(`${p}*`);
  for (const k of keys) n += Number(await db.del(k)) || 0;
  return { found: keys.length, deleted: n, remaining: (await db.keys(`${p}*`)).length };
}

export function summarize(name, results) {
  const pass = results.filter((r) => r.ok === true).length;
  const fail = results.filter((r) => r.ok === false);
  console.log(`\n[${name}] ${pass}/${results.length} passed`);
  for (const r of results) console.log(`  ${r.ok === true ? "PASS" : r.ok === false ? "FAIL" : "SKIP"} ${r.feature}${r.detail ? "  — " + r.detail : ""}`);
  return fail.length;
}
