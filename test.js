// End-to-end test of every SSDiskDB feature against the server in DB_URL.
//
//   node test.js
//
// DB_URL comes from .env.local (or the environment). Either transport works:
//   ssdiskdb://<api-key>@localhost:8971/<server-id>        HTTP RPC, the dashboard port
//   ssdiskdb+grpc://<api-key>@localhost:8972/<server-id>   gRPC, the gRPC port
// Every call is scoped to the server ID's namespace.
//
// Every key this test writes starts with "e2e:", and the keys stay after the
// run, without any expiry, so you can look at them in the dashboard (search
// for e2e:). Each run first deletes the previous run's e2e: keys and touches
// nothing else. For the same reason it never calls flush() or flushall() (they
// would empty the whole namespace), setCredentials() (it would change the
// admin account) or startDashboard() (it starts a second server). Transactions and Pub/Sub are
// in-process only; over a remote connection the test checks that they are refused.
const { describe, test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { connect, parseConnectionString } = require("@manojgowdain/ssdiskdb");

const envFile = path.join(__dirname, ".env.local");
if (!process.env.DB_URL && fs.existsSync(envFile)) process.loadEnvFile(envFile);
const DB_URL = process.env.DB_URL;
if (!DB_URL) {
  console.error("DB_URL is not set. Add DB_URL=ssdiskdb://<api-key>@<host>:<port>/<server-id> to .env.local.");
  process.exit(1);
}

/** Prefix for every key the test writes; `k("name")` is a key under it. */
const P = "e2e:";
const k = (name) => `${P}${name}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** DB_URL with its API key replaced, for the authentication tests. */
const withKey = (key) => DB_URL.replace(/^(ssdiskdb(?:\+grpc)?:\/\/)[^@]+@/, `$1${key}@`);

const target = parseConnectionString(DB_URL);
// A gRPC client pointed at the dashboard's HTTP port only sees "read ECONNRESET": say what is wrong instead.
if (target.grpcTarget && target.grpcTarget.endsWith(":8971")) {
  console.error("DB_URL uses ssdiskdb+grpc:// with port 8971, the dashboard's HTTP port. Use port 8972 for gRPC, or ssdiskdb:// with port 8971.");
  process.exit(1);
}
/** How each transport words "this call is local-only". */
const REFUSED_REMOTELY = /not supported|not implemented by the gRPC transport/;
let db;

describe(`SSDiskDB over ${target.remoteUrl ?? target.grpcTarget} as "${target.serverId}"`, () => {
  before(async () => {
    db = await connect(DB_URL);
    // Start from a clean slate: remove what the previous run left for the dashboard.
    for (const key of await db.keys(`${P}*`)) await db.del(key);
  });

  after(async () => {
    await db?.close();
  });

  describe("connection and authentication", () => {
    test("DB_URL parses to a transport, an API key and a server ID", () => {
      assert.ok(target.remoteUrl || target.grpcTarget);
      assert.ok(target.apiKey, "DB_URL has an API key");
      assert.ok(target.serverId, "DB_URL has a server ID");
    });

    test("a wrong API key is refused", async () => {
      await assert.rejects(connect(withKey("not-the-real-key")), /Forbidden|Invalid API key/);
    });

    test("a second connection sees the first one's writes", async () => {
      await db.set(k("shared"), { from: "first" });
      const second = await connect(DB_URL);
      try {
        assert.deepEqual(await second.get(k("shared")), { from: "first" });
      } finally {
        await second.close();
      }
    });
  });

  describe("strings", () => {
    test("set and get keep JSON values and Buffers", async () => {
      assert.equal(await db.set(k("str"), "hello"), 1);
      assert.equal(await db.get(k("str")), "hello");
      const value = { id: 7, tags: ["a", "b"], nested: { ok: true }, n: null };
      await db.set(k("obj"), value);
      assert.deepEqual(await db.get(k("obj")), value);
      await db.set(k("num"), 42.5);
      assert.equal(await db.get(k("num")), 42.5);
      await db.set(k("buf"), Buffer.from([0, 1, 2, 255]));
      const buffer = await db.get(k("buf"));
      assert.ok(Buffer.isBuffer(buffer), `a Buffer comes back as a Buffer, not ${typeof buffer}`);
      assert.deepEqual([...buffer], [0, 1, 2, 255]);
      assert.equal(await db.get(k("missing")), undefined);
    });

    test("set options: nx, xx, get and keepTtl", async () => {
      assert.equal(await db.set(k("opt"), "a", { nx: true }), 1);
      assert.equal(await db.set(k("opt"), "b", { nx: true }), 0, "nx skips an existing key");
      assert.equal(await db.get(k("opt")), "a");
      assert.equal(await db.set(k("opt-none"), "x", { xx: true }), 0, "xx skips a missing key");
      assert.equal(await db.get(k("opt-none")), undefined);
      assert.equal(await db.set(k("opt"), "c", { xx: true, ttl: 60_000 }), 1);
      assert.equal(await db.set(k("opt"), "d", { get: true, keepTtl: true }), "c", "get returns the old value");
      assert.ok((await db.pttl(k("opt"))) > 0, "keepTtl keeps the expiry");
      await db.set(k("opt"), "e");
      assert.equal(await db.pttl(k("opt")), -1, "a plain set clears the expiry");
      await assert.rejects(db.set(k("opt"), "f", { nx: true, xx: true }), /syntax/);
    });

    test("setnx, getset, append and strlen", async () => {
      assert.equal(await db.setnx(k("nx"), "first"), 1);
      assert.equal(await db.setnx(k("nx"), "second"), 0);
      assert.equal(await db.getset(k("nx"), "third"), "first");
      assert.equal(await db.get(k("nx")), "third");
      assert.equal(await db.getset(k("gs-new"), "v"), undefined);
      await db.set(k("log"), "start");
      assert.equal(await db.append(k("log"), "-more"), 10);
      assert.equal(await db.get(k("log")), "start-more");
      await db.set(k("utf8"), "héllo");
      assert.equal(await db.strlen(k("utf8")), 6, "strlen counts UTF-8 bytes");
    });

    test("incr, decr, incrby and decrby", async () => {
      assert.equal(await db.incr(k("counter")), 1);
      assert.equal(await db.incrby(k("counter"), 10), 11);
      assert.equal(await db.decr(k("counter")), 10);
      assert.equal(await db.decrby(k("counter"), 4), 6);
      assert.equal(await db.get(k("counter")), 6);
      await db.set(k("word"), "abc");
      await assert.rejects(db.incr(k("word")), /integer/);
    });
  });

  describe("bulk operations and scanning", () => {
    test("mset, mget, msetnx and mdelete", async () => {
      assert.equal(await db.mset([[k("m1"), 1], { key: k("m2"), value: { two: 2 } }]), 2);
      assert.deepEqual(await db.mget([k("m1"), k("m2"), k("m-missing")]), [1, { two: 2 }, undefined]);
      assert.equal(await db.msetnx([[k("m1"), "x"], [k("m3"), 3]]), 0, "msetnx writes nothing when a key exists");
      assert.equal(await db.get(k("m3")), undefined);
      assert.ok((await db.msetnx([[k("m3"), 3], [k("m4"), 4]])) > 0);
      assert.deepEqual(await db.mget([k("m3"), k("m4")]), [3, 4]);
      assert.equal(await db.mdelete([k("m1"), k("m2"), k("m-missing")]), 3, "mdelete returns the number of unique keys requested");
      assert.deepEqual(await db.mget([k("m1"), k("m2")]), [undefined, undefined]);
    });

    test("batch applies sets and deletes together", async () => {
      await db.set(k("b-old"), "old");
      const applied = await db.batch([
        { type: "set", key: k("b1"), value: "one" },
        { type: "set", key: k("b2"), value: { two: 2 }, ttl: 60_000 },
        { type: "delete", key: k("b-old") }
      ]);
      assert.equal(applied, 3);
      assert.deepEqual(await db.mget([k("b1"), k("b2"), k("b-old")]), ["one", { two: 2 }, undefined]);
      assert.ok((await db.pttl(k("b2"))) > 0, "a batch set keeps its ttl");
    });

    test("scan pages through a prefix with a cursor; streamScan yields every entry", async () => {
      const prefix = k("scan:");
      await db.mset(Array.from({ length: 7 }, (_, i) => [`${prefix}${i}`, i]));
      const seen = new Map();
      let cursor = null;
      let pages = 0;
      do {
        const page = await db.scan({ prefix, limit: 3, cursor });
        assert.ok(page.entries.length <= 3);
        for (const { key, value } of page.entries) seen.set(key, value);
        cursor = page.cursor;
        pages++;
      } while (cursor && pages < 10);
      assert.equal(seen.size, 7);
      assert.ok(pages >= 3, `7 entries in pages of 3 take at least 3 pages, took ${pages}`);
      assert.equal(seen.get(`${prefix}4`), 4);
      const streamed = [];
      for await (const entry of db.streamScan({ prefix, limit: 2 })) streamed.push(entry.key);
      assert.deepEqual(streamed.sort(), [...seen.keys()].sort());
    });
  });

  describe("hashes", () => {
    test("hset, hget, hmset, hmget, hgetall, hkeys, hvals, hlen and hexists", async () => {
      const user = k("user:1");
      assert.equal(await db.hset(user, "name", "Ada"), 1);
      assert.equal(await db.hmset(user, { city: "London", born: 1815 }), 2);
      assert.equal(await db.hget(user, "name"), "Ada");
      assert.equal(await db.hget(user, "missing"), undefined);
      assert.deepEqual(await db.hmget(user, ["born", "missing", "name"]), [1815, undefined, "Ada"]);
      assert.deepEqual(await db.hgetall(user), { name: "Ada", city: "London", born: 1815 });
      assert.deepEqual((await db.hkeys(user)).sort(), ["born", "city", "name"]);
      assert.deepEqual((await db.hvals(user)).map(String).sort(), ["1815", "Ada", "London"]);
      assert.equal(await db.hlen(user), 3);
      assert.equal(await db.hexists(user, "city"), true);
      assert.equal(await db.hexists(user, "zip"), false);
      assert.deepEqual(await db.hgetall(k("no-hash")), {});
    });

    test("hdel, hincrby, and names or fields containing ':'", async () => {
      const name = k("h2");
      await db.hset(name, "a:b", 1);
      await db.hset(`${name}:a`, "b", 2);
      assert.equal(await db.hget(name, "a:b"), 1);
      assert.equal(await db.hget(`${name}:a`, "b"), 2, "a different record from field a:b of h2");
      assert.equal(await db.hincrby(name, "visits", 5), 5);
      assert.equal(await db.hincrby(name, "visits", -2), 3);
      assert.equal(await db.hdel(name, "a:b"), 1);
      assert.equal(await db.hdel(name, "a:b"), 0);
      await db.hset(name, "text", "abc");
      await assert.rejects(db.hincrby(name, "text", 1), /integer/);
    });

    test("a field's ttl option expires only that field", async () => {
      const name = k("h-ttl");
      await db.hset(name, "short", 1, { ttl: 300 });
      await db.hset(name, "long", 2);
      await sleep(700);
      assert.deepEqual(await db.hgetall(name), { long: 2 });
    });
  });

  describe("lists", () => {
    test("lpush, rpush, lpop, rpop, lrange, llen and lindex", async () => {
      const list = k("jobs");
      assert.equal(await db.rpush(list, ["one", "two"]), 2);
      assert.equal(await db.lpush(list, ["urgent"]), 3);
      assert.deepEqual(await db.lrange(list, 0, -1), ["urgent", "one", "two"]);
      assert.deepEqual(await db.lrange(list, 1, 1), ["one"]);
      assert.equal(await db.llen(list), 3);
      assert.equal(await db.lindex(list, 0), "urgent");
      assert.equal(await db.lindex(list, 99), undefined);
      assert.equal(await db.lpop(list), "urgent");
      assert.equal(await db.rpop(list), "two");
      assert.deepEqual(await db.lrange(list, 0, -1), ["one"]);
      await db.rpush(list, [{ id: 1 }]);
      assert.deepEqual(await db.rpop(list), { id: 1 }, "list items keep JSON values");
    });

    test("an empty or missing list", async () => {
      assert.equal(await db.lpop(k("no-list")), undefined);
      assert.equal(await db.rpop(k("no-list")), undefined);
      assert.deepEqual(await db.lrange(k("no-list"), 0, -1), []);
      assert.equal(await db.llen(k("no-list")), 0);
    });
  });

  describe("sets", () => {
    test("sadd, srem, smembers, sismember and scard", async () => {
      const set = k("roles");
      assert.equal(await db.sadd(set, ["reader", "writer", "reader"]), 2, "duplicates count once");
      assert.equal(await db.sadd(set, ["writer", "admin"]), 1);
      assert.deepEqual((await db.smembers(set)).sort(), ["admin", "reader", "writer"]);
      assert.equal(await db.sismember(set, "writer"), true);
      assert.equal(await db.sismember(set, "guest"), false);
      assert.equal(await db.scard(set), 3);
      assert.equal(await db.srem(set, ["admin", "guest"]), 1);
      assert.equal(await db.scard(set), 2);
      assert.deepEqual(await db.smembers(k("no-set")), []);
      assert.equal(await db.scard(k("no-set")), 0);
    });
  });

  describe("sorted sets", () => {
    test("zset, zscore, zget, zrank, zrange and zcard", async () => {
      const scores = k("scores");
      assert.equal(await db.zset(scores, "ada", 42), 1);
      await db.zset(scores, "lin", 38);
      await db.zset(scores, "grace", 50);
      assert.deepEqual(await db.zrange(scores, 0, -1), ["lin", "ada", "grace"], "ordered by score");
      assert.deepEqual(await db.zrange(scores, 0, 1), ["lin", "ada"]);
      assert.equal(await db.zscore(scores, "ada"), 42);
      assert.equal(await db.zget(scores, "ada"), 42);
      assert.equal(await db.zrank(scores, "lin"), 0);
      assert.equal(await db.zrank(scores, "grace"), 2);
      assert.equal(await db.zcard(scores), 3);
      await db.zset(scores, "lin", 99);
      assert.deepEqual(await db.zrange(scores, 0, -1), ["ada", "grace", "lin"], "a new score moves the member");
    });

    test("zrem, zdel, missing members and invalid scores", async () => {
      const scores = k("scores2");
      await db.zset(scores, "a", 1);
      await db.zset(scores, "b", 2);
      assert.equal(await db.zrem(scores, "a"), 1);
      assert.equal(await db.zrem(scores, "a"), 0);
      assert.equal(await db.zdel(scores, "b"), 1);
      assert.equal(await db.zcard(scores), 0);
      assert.equal(await db.zscore(scores, "a"), undefined);
      assert.equal(await db.zrank(scores, "a"), undefined);
      await assert.rejects(db.zset(scores, "c", Number.POSITIVE_INFINITY));
    });
  });

  describe("key management", () => {
    test("type and exists recognise every data type", async () => {
      const keys = {
        string: k("t-string"), hash: k("t-hash"), list: k("t-list"), set: k("t-set"), zset: k("t-zset"),
        pf: k("t-pf"), geo: k("t-geo"), stream: k("t-stream"), json: k("t-json")
      };
      await db.set(keys.string, "s");
      await db.hset(keys.hash, "f", 1);
      await db.rpush(keys.list, ["x"]);
      await db.sadd(keys.set, ["x"]);
      await db.zset(keys.zset, "m", 1);
      await db.pfadd(keys.pf, ["x"]);
      await db.geoadd(keys.geo, [{ longitude: 13.4, latitude: 52.5, member: "berlin" }]);
      await db.xadd(keys.stream, { a: 1 });
      await db.jsonset(keys.json, { a: 1 });
      for (const [type, key] of Object.entries(keys)) {
        assert.equal(await db.type(key), type, key);
        assert.equal(await db.exists(key), true, key);
      }
      assert.equal(await db.type(k("nothing")), "none");
      assert.equal(await db.exists(k("nothing")), false);
    });

    test("del and unlink remove a key of any type; del { type } only that type", async () => {
      await db.hset(k("d-hash"), "a", 1);
      await db.hset(k("d-hash"), "b", 2);
      assert.equal(await db.del(k("d-hash")), 1, "a hash is deleted with all its fields");
      assert.equal(await db.del(k("d-hash")), 0);
      assert.deepEqual(await db.hgetall(k("d-hash")), {});
      await db.rpush(k("d-list"), ["x"]);
      assert.equal(await db.unlink(k("d-list")), 1);
      await db.set(k("both"), "s");
      await db.rpush(k("both"), ["x"]);
      assert.equal(await db.del(k("both"), { type: "string" }), 1);
      assert.equal(await db.get(k("both")), undefined);
      assert.equal(await db.type(k("both")), "list", "the list of the same name survives");
      await assert.rejects(db.del(k("both"), { type: "bogus" }));
    });

    test("rename and renamenx move any type, with its expiry", async () => {
      await db.hset(k("src"), "a", 1);
      await db.expire(k("src"), 60_000);
      await db.set(k("dst"), "old string");
      await db.rename(k("src"), k("dst"));
      assert.deepEqual(await db.hgetall(k("dst")), { a: 1 });
      assert.equal(await db.get(k("dst")), undefined, "rename replaces whatever the destination held");
      assert.equal(await db.exists(k("src")), false);
      assert.ok((await db.pttl(k("dst"))) > 0, "the expiry moves with the key");
      await assert.rejects(db.rename(k("missing"), k("x")), /no such key/);
      await db.rpush(k("q"), ["a"]);
      assert.equal(await db.renamenx(k("q"), k("dst")), false, "renamenx refuses an existing destination");
      assert.equal(await db.renamenx(k("q"), k("q2")), true);
      assert.deepEqual(await db.lrange(k("q2"), 0, -1), ["a"]);
    });

    test("keys, randomkey and dbsize", async () => {
      const before = await db.dbsize();
      await db.set(k("ks:a"), 1);
      await db.set(k("ks:b"), 2);
      await db.hset(k("ks:h"), "f1", 1);
      await db.hset(k("ks:h"), "f2", 2);
      assert.equal(await db.dbsize(), before + 3, "a hash counts as one key");
      assert.deepEqual((await db.keys(`${k("ks:")}*`)).sort(), [k("ks:a"), k("ks:b"), k("ks:h")]);
      assert.equal(typeof (await db.randomkey()), "string");
    });

    test("getAllKeysPage pages through every type; getAllKeys lists them", async () => {
      await db.set(k("page:s"), "v");
      await db.hset(k("page:h"), "f", 1);
      await db.rpush(k("page:l"), ["x"]);
      const found = [];
      let cursor = null;
      do {
        const page = await db.getAllKeysPage({ search: k("page:"), limit: 2, cursor });
        assert.ok(page.entries.length <= 2);
        // Hash and sorted-set names are listed with ':' stored as %3A.
        found.push(...page.entries.map((entry) => decodeURIComponent(entry.key)));
        cursor = page.cursor;
      } while (cursor);
      assert.equal(found.length, 3, `found ${JSON.stringify(found)}`);
      for (const name of ["page:s", "page:h", "page:l"]) {
        assert.ok(found.some((key) => key.includes(k(name))), `${name} is listed`);
      }
      const all = await db.getAllKeys();
      assert.ok(Array.isArray(all) && all.some((entry) => entry.key.includes(k("page:s"))));
    });
  });

  describe("expiration", () => {
    test("ttl and pttl: -1 without expiry, -2 when missing", async () => {
      await db.set(k("forever"), 1);
      assert.equal(await db.ttl(k("forever")), -1);
      assert.equal(await db.pttl(k("missing")), -2);
      await db.set(k("temp"), 1, { ttl: 30_000 });
      const left = await db.pttl(k("temp"));
      assert.ok(left > 0 && left <= 30_000, String(left));
    });

    test("expire, pexpire, expireat and persist", async () => {
      await db.set(k("e"), 1);
      assert.equal(await db.expire(k("e"), 60_000), true);
      assert.ok((await db.ttl(k("e"))) > 0);
      assert.equal(await db.pexpire(k("e"), 120_000), true);
      assert.ok((await db.pttl(k("e"))) > 60_000);
      assert.equal(await db.expireat(k("e"), Date.now() + 90_000), true);
      const left = await db.pttl(k("e"));
      assert.ok(left > 60_000 && left <= 90_000, String(left));
      assert.equal(await db.persist(k("e")), true);
      assert.equal(await db.ttl(k("e")), -1);
      assert.equal(await db.persist(k("e")), false, "nothing to remove the second time");
      assert.equal(await db.expire(k("missing"), 1_000), false);
      assert.equal(await db.expireat(k("e"), Date.now() - 1), true, "a past time deletes the key");
      assert.equal(await db.exists(k("e")), false);
      await assert.rejects(db.expire(k("e2"), -5));
    });

    test("expired strings, hashes and lists disappear", async () => {
      await db.set(k("x-str"), 1, { ttl: 300 });
      await db.hset(k("x-hash"), "a", 1);
      await db.hset(k("x-hash"), "b", 2);
      await db.pexpire(k("x-hash"), 300);
      await db.rpush(k("x-list"), ["a"]);
      await db.pexpire(k("x-list"), 300);
      await sleep(800);
      assert.equal(await db.get(k("x-str")), undefined);
      assert.equal(await db.pttl(k("x-str")), -2);
      assert.deepEqual(await db.hgetall(k("x-hash")), {});
      assert.equal(await db.type(k("x-hash")), "none");
      assert.equal(await db.exists(k("x-list")), false);
    });
  });

  describe("bitmaps", () => {
    test("setbit, getbit, bitcount and bitop", async () => {
      assert.equal(await db.setbit(k("bits1"), 5, 1), 0, "setbit returns the previous bit");
      assert.equal(await db.setbit(k("bits1"), 5, 1), 1);
      await db.setbit(k("bits1"), 1, 1);
      assert.equal(await db.getbit(k("bits1"), 5), 1);
      assert.equal(await db.getbit(k("bits1"), 2), 0);
      assert.equal(await db.bitcount(k("bits1")), 2);
      await db.setbit(k("bits2"), 1, 1);
      await db.setbit(k("bits2"), 7, 1);
      await db.bitop("AND", k("bits-and"), [k("bits1"), k("bits2")]);
      assert.equal(await db.bitcount(k("bits-and")), 1);
      assert.equal(await db.getbit(k("bits-and"), 1), 1);
      await db.bitop("OR", k("bits-or"), [k("bits1"), k("bits2")]);
      assert.equal(await db.bitcount(k("bits-or")), 3);
      await db.bitop("XOR", k("bits-xor"), [k("bits1"), k("bits2")]);
      assert.equal(await db.bitcount(k("bits-xor")), 2);
      await assert.rejects(db.setbit(k("bits1"), -1, 1));
    });

    test("bitfield GET, SET and INCRBY act on single bits", async () => {
      const result = await db.bitfield(k("bf"), [
        { operation: "SET", offset: 3, value: 1 },
        { operation: "GET", offset: 3 },
        { operation: "INCRBY", offset: 4, value: 1 }
      ]);
      assert.equal(result.length, 3);
      assert.equal(result[0], 0, "SET returns the previous bit");
      assert.equal(result[1], 1);
      assert.equal(await db.getbit(k("bf"), 4), 1);
    });
  });

  describe("HyperLogLog-like exact sets", () => {
    test("pfadd, pfcount and pfmerge", async () => {
      assert.equal(await db.pfadd(k("pf1"), ["u1", "u2", "u1"]), 1);
      assert.equal(await db.pfadd(k("pf1"), ["u2"]), 0, "nothing new to add");
      await db.pfadd(k("pf2"), ["u2", "u3"]);
      assert.equal(await db.pfcount([k("pf1")]), 2);
      assert.equal(await db.pfcount([k("pf1"), k("pf2")]), 3, "the union counts each member once");
      await db.pfadd(k("pf-dest"), ["d1"]);
      await db.pfmerge(k("pf-dest"), [k("pf1"), k("pf2")]);
      assert.equal(await db.pfcount([k("pf-dest")]), 4, "pfmerge keeps the destination's members");
    });
  });

  describe("geospatial", () => {
    test("geoadd, geodist and geosearch", async () => {
      const places = k("places");
      assert.equal(await db.geoadd(places, [
        { longitude: -0.1276, latitude: 51.5072, member: "London" },
        { longitude: 2.3522, latitude: 48.8566, member: "Paris" },
        { longitude: -0.0877, latitude: 51.4655, member: "Brixton" }
      ]), 3);
      assert.equal(await db.geoadd(places, [{ longitude: -0.1276, latitude: 51.5072, member: "London" }]), 0);
      const km = await db.geodist(places, "London", "Paris", "km");
      assert.ok(km > 330 && km < 350, `London-Paris is about 343 km, got ${km}`);
      const metres = await db.geodist(places, "London", "Paris", "m");
      assert.ok(Math.abs(metres - km * 1000) < 1);
      assert.equal(await db.geodist(places, "London", "Nowhere"), undefined);
      assert.deepEqual((await db.geosearch(places, -0.12, 51.5, 10, "km")).sort(), ["Brixton", "London"]);
      assert.deepEqual((await db.geosearch(places, -0.12, 51.5, 500, "km")).sort(), ["Brixton", "London", "Paris"]);
      await assert.rejects(db.geoadd(places, [{ longitude: 0, latitude: 89, member: "pole" }]));
    });
  });

  describe("streams", () => {
    test("xadd, xrange and xread", async () => {
      const events = k("events");
      const first = await db.xadd(events, { kind: "created", n: 1 });
      assert.match(first, /^\d+-\d+$/);
      const second = await db.xadd(events, { kind: "updated" });
      const third = await db.xadd(events, { kind: "deleted" });
      assert.deepEqual((await db.xrange(events, "-", "+")).map((entry) => entry.id), [first, second, third]);
      assert.deepEqual((await db.xrange(events, "-", "+", 2)).length, 2);
      assert.deepEqual((await db.xrange(events, `(${first}`, "+")).map((entry) => entry.id), [second, third], "( makes the bound exclusive");
      const [entry] = await db.xrange(events, first, first);
      assert.deepEqual(entry.fields, { kind: "created", n: 1 });
      const read = await db.xread({ [events]: first }, 10);
      const entries = read.find((stream) => stream.key === events)?.entries ?? [];
      assert.deepEqual(entries.map((e) => e.id), [second, third], "xread returns entries after the ID");
      const none = await db.xread({ [events]: "$" }, 10);
      assert.equal(none.flatMap((stream) => stream.entries).length, 0, "$ returns none of the existing entries");
    });

    test("explicit IDs must increase; malformed IDs are refused", async () => {
      const log = k("log-stream");
      assert.equal(await db.xadd(log, { a: 1 }, "1000-0"), "1000-0");
      assert.equal(await db.xadd(log, { a: 2 }, "1000-1"), "1000-1");
      await assert.rejects(db.xadd(log, { a: 3 }, "999-0"));
      await assert.rejects(db.xadd(log, { a: 4 }, "not-an-id"));
    });
  });

  describe("JSON documents", () => {
    test("jsonset, jsonget and jsondel with $.paths", async () => {
      const doc = k("profile");
      assert.equal(await db.jsonset(doc, { name: "Ada", address: { city: "London" }, tags: ["a", "b", "c"] }), true);
      assert.equal(await db.jsonget(doc, "$.name"), "Ada");
      assert.equal(await db.jsonget(doc, "$.address.city"), "London");
      assert.equal(await db.jsonget(doc, "$.missing"), undefined);
      assert.deepEqual(await db.jsonget(doc), { name: "Ada", address: { city: "London" }, tags: ["a", "b", "c"] });
      assert.equal(await db.jsondel(doc, "$.address.city"), 1);
      assert.deepEqual(await db.jsonget(doc, "$.address"), {});
      assert.equal(await db.jsondel(doc, "$.tags.1"), 1);
      assert.deepEqual(await db.jsonget(doc, "$.tags"), ["a", "c"], "deleting an array element removes it");
      assert.equal(await db.jsondel(doc), 1);
      assert.equal(await db.jsonget(doc), undefined);
    });

    test("prototype paths are refused", async () => {
      await db.jsonset(k("doc2"), { a: 1 });
      await assert.rejects(db.jsonget(k("doc2"), "$.__proto__"));
      await assert.rejects(db.jsondel(k("doc2"), "$.constructor"));
    });
  });

  describe("statistics", () => {
    test("stats reports the server's counters", async () => {
      const before = await db.stats();
      for (const field of ["reads", "writes", "deletes", "expiredKeys", "cacheHits", "cacheMisses", "operationsPerSecond",
        "activeConnections", "bytesRead", "bytesWritten", "ttlCleanupRuns", "ttlCleanupKeysDeleted"]) {
        assert.equal(typeof before[field], "number", field);
      }
      await db.set(k("stats"), "x");
      await db.get(k("stats"));
      const later = await db.stats();
      assert.ok(later.writes > before.writes, "writes went up");
      assert.ok(later.reads > before.reads, "reads went up");
    });
  });

  describe("refused over a remote connection", () => {
    test("transactions and WATCH", async () => {
      for (const call of [() => db.multi(), () => db.exec(), () => db.discard(), () => db.watch([k("w")]), () => db.unwatch()]) {
        await assert.rejects(call(), REFUSED_REMOTELY);
      }
    });

    test("Pub/Sub", async () => {
      await assert.rejects(db.publish("news", "hi"), REFUSED_REMOTELY);
      await assert.rejects(db.subscribe("news", () => {}), REFUSED_REMOTELY);
      await assert.rejects(db.unsubscribe("news"), REFUSED_REMOTELY);
      await assert.rejects(db.psubscribe("n*", () => {}), REFUSED_REMOTELY);
      await assert.rejects(db.punsubscribe("n*"), REFUSED_REMOTELY);
      await assert.rejects(db.pubsubChannels(), REFUSED_REMOTELY);
      await assert.rejects(db.pubsubNumsub("news"), REFUSED_REMOTELY);
    });

    test("admin credentials and starting servers", async () => {
      await assert.rejects(db.getCredentials(), /not supported/);
      await assert.rejects(db.setCredentials("x", "y"), /not supported/);
      await assert.rejects(db.startGrpcServer(), /Cannot start/);
      await assert.rejects(db.startRespServer(), /Cannot start/);
    });
  });

  test("the keys left for the dashboard never expire", async () => {
    const keys = await db.keys(`${P}*`);
    assert.ok(keys.length > 0, "the run leaves data to look at");
    for (const key of keys) await db.persist(key);
    for (const key of keys) assert.equal(await db.ttl(key), -1, `${key} has no expiry`);
  });
});
