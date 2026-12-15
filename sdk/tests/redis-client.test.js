// Compatibility with a real Redis client library (node-redis v5, RESP2).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createClient } = require("redis");
const { openDb } = require("./helpers.cjs");
const { SUPPORTED_COMMANDS } = require("../dist/cjs/core/resp/server.js");

async function client(t, db, options = {}) {
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0, ...options.server });
  const redis = createClient({ url: `redis://${options.auth ?? ""}${address}`, RESP: 2 });
  redis.on("error", () => {});
  await redis.connect();
  t.after(() => redis.close?.() ?? redis.quit());
  return redis;
}

test("node-redis connects (HELLO 2, CLIENT SETINFO) and data written over RESP is native data", async (t) => {
  const { db } = await openDb(t);
  const redis = await client(t, db);
  await redis.set("user:1", "Manoj");
  assert.equal(await redis.get("user:1"), "Manoj");
  assert.equal(await db.get("user:1"), "Manoj", "the native API reads what Redis clients write");

  await db.hmset("profile", { role: "admin" });
  assert.deepEqual({ ...(await redis.hGetAll("profile")) }, { role: "admin" });
  assert.equal(await redis.hSet("profile", { team: "core", role: "owner" }), 1, "HSET counts new fields");

  await redis.zAdd("board", [{ score: 2, value: "b" }, { score: 1, value: "a" }, { score: 3, value: "c" }]);
  assert.deepEqual(await redis.zRange("board", 0, -1), ["a", "b", "c"]);
  assert.deepEqual(await redis.zRange("board", 2, "+inf", { BY: "SCORE" }), ["b", "c"]);
  assert.deepEqual(await redis.zRangeWithScores("board", 0, 0, { REV: true }), [{ value: "c", score: 3 }]);
  assert.deepEqual(await db.zrevrange("board", 0, 0), ["c"]);

  await redis.set("session", "x", { EX: 100 });
  const ttl = await redis.ttl("session");
  assert.ok(ttl > 90 && ttl <= 100);
  await redis.pExpireAt("session", Date.now() + 50_000);
  assert.ok((await db.pttl("session")) > 40_000);

  await redis.rPush("queue", ["a", "b"]);
  assert.deepEqual(await redis.lRange("queue", 0, -1), ["a", "b"]);
  await redis.sAdd("tags", ["x", "y"]);
  assert.deepEqual((await redis.sMembers("tags")).sort(), ["x", "y"]);
  assert.equal(await redis.incrBy("counter", 5), 5);
});

test("SCAN iterates every key once across pages, with MATCH and TYPE", async (t) => {
  const { db } = await openDb(t);
  const redis = await client(t, db);
  await db.mset(Array.from({ length: 250 }, (_, i) => [`s:${i}`, i]));
  for (let i = 0; i < 30; i++) await db.hset(`h:${i}`, "f", i);
  await db.zset("z:only", "m", 1);
  const seen = [];
  for await (const keys of redis.scanIterator({ COUNT: 17 })) seen.push(...keys);
  assert.equal(seen.length, 281);
  assert.equal(new Set(seen).size, 281);
  const hashes = [];
  for await (const keys of redis.scanIterator({ TYPE: "hash", MATCH: "h:1*" })) hashes.push(...keys);
  assert.deepEqual(hashes.sort(), ["h:1", "h:10", "h:11", "h:12", "h:13", "h:14", "h:15", "h:16", "h:17", "h:18", "h:19"]);
  const native = await db.scanKeys({ count: 1000 });
  assert.equal(native.cursor, "0");
  assert.equal(native.keys.length, 281);
});

test("binary values survive RESP; binary keys are refused clearly", async (t) => {
  const { db } = await openDb(t);
  const redis = await client(t, db);
  const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x41]);
  await redis.set("blob", bytes);
  assert.deepEqual(await db.get("blob"), bytes, "stored as raw bytes, not mangled UTF-8");
  const back = await redis.withTypeMapping({ [require("redis").RESP_TYPES.BLOB_STRING]: Buffer }).get("blob");
  assert.deepEqual(back, bytes);
  await assert.rejects(redis.set(Buffer.from([0xff, 0xfe]), "v"), /binary \(non UTF-8\) keys/);
});

test("MULTI/EXEC runs queued commands in order; errors abort with EXECABORT", async (t) => {
  const { db } = await openDb(t);
  const redis = await client(t, db);
  assert.deepEqual(await redis.multi().set("a", "1").incr("a").get("a").exec(), ["OK", 2, "2"]);
  // INCR on "x" fails inside EXEC, like Redis: the reply carries the error and the SET before it still applied.
  await assert.rejects(redis.multi().set("b", "x").incr("b").exec(), (error) => {
    assert.equal(error.replies[0], "OK");
    assert.match(String(error.replies[1]?.message ?? error.replies[1]), /not an integer/);
    return true;
  });
  assert.equal(await db.get("b"), "x");
  // A command rejected while queueing (wrong arity) discards the whole transaction.
  const raw = await redis.sendCommand(["MULTI"]);
  assert.equal(raw, "OK");
  await assert.rejects(redis.sendCommand(["SET", "c"]), /wrong number of arguments/);
  await assert.rejects(redis.sendCommand(["EXEC"]), /EXECABORT/);
});

test("password-protected listener: node-redis authenticates through HELLO AUTH", async (t) => {
  const { db } = await openDb(t);
  const redis = await client(t, db, { server: { password: "s3cret-pass" }, auth: "default:s3cret-pass@" });
  assert.equal(await redis.ping(), "PONG");
  await redis.set("k", "v");
  assert.equal(await db.get("k"), "v");
});

test("unsupported commands answer an error and are counted for migration planning", async (t) => {
  const { db } = await openDb(t);
  const redis = await client(t, db);
  await assert.rejects(redis.sendCommand(["XGROUP", "CREATE", "s", "g", "$"]), /unknown command 'XGROUP'/);
  await assert.rejects(redis.sendCommand(["XGROUP", "CREATE", "s", "g", "$"]), /unknown command/);
  assert.deepEqual((await db.stats()).unsupportedCommands, { XGROUP: 2 });
  assert.match(await db.metricsText(), /ssdiskdb_resp_unsupported_commands_total\{command="XGROUP"\} 2/);
  assert.ok(SUPPORTED_COMMANDS.includes("HELLO") && SUPPORTED_COMMANDS.includes("SCAN"));
  assert.equal(await redis.sendCommand(["COMMAND", "COUNT"]), SUPPORTED_COMMANDS.length);
});
