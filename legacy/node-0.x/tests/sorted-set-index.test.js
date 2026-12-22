const test = require("node:test");
const assert = require("node:assert/strict");
const { Level } = require("level");
const { connect, openDb, tempDir } = require("./helpers.cjs");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function seed(db) {
  await db.zset("board", "carol", 30);
  await db.zset("board", "alice", 10);
  await db.zset("board", "dave", -5);
  await db.zset("board", "bob", 20);
  await db.zset("board", "erin", 20);
}

test("ranges walk the score index in order, both directions, with Redis tie order", async (t) => {
  const { db } = await openDb(t);
  await seed(db);
  assert.deepEqual(await db.zrange("board", 0, -1), ["dave", "alice", "bob", "erin", "carol"]);
  assert.deepEqual(await db.zrevrange("board", 0, -1), ["carol", "erin", "bob", "alice", "dave"]);
  assert.deepEqual(await db.zrange("board", 1, 2), ["alice", "bob"]);
  assert.deepEqual(await db.zrange("board", -2, -1), ["erin", "carol"]);
  assert.deepEqual(await db.zrange("board", 3, 100), ["erin", "carol"]);
  assert.deepEqual(await db.zrange("board", 4, 1), []);
  assert.deepEqual(await db.zrange("board", -100, -6), []);
  assert.deepEqual(await db.zrange("missing", 0, -1), []);
  assert.deepEqual(await db.zrevrange("board", 0, 1, { withScores: true }), [{ member: "carol", score: 30 }, { member: "erin", score: 20 }]);
  // Equal scores sort by member bytes (uppercase before lowercase), as in Redis.
  await db.zset("ties", "b", 1);
  await db.zset("ties", "B", 1);
  await db.zset("ties", "a", 1);
  assert.deepEqual(await db.zrange("ties", 0, -1), ["B", "a", "b"]);
});

test("score ranges honour inclusive, exclusive and infinite bounds, LIMIT and WITHSCORES", async (t) => {
  const { db } = await openDb(t);
  await seed(db);
  assert.deepEqual(await db.zrangebyscore("board", 10, 20), ["alice", "bob", "erin"]);
  assert.deepEqual(await db.zrangebyscore("board", "(10", 20), ["bob", "erin"]);
  assert.deepEqual(await db.zrangebyscore("board", 10, "(20"), ["alice"]);
  assert.deepEqual(await db.zrangebyscore("board", "-inf", 0), ["dave"]);
  assert.deepEqual(await db.zrangebyscore("board", 25, "+inf", { withScores: true }), [{ member: "carol", score: 30 }]);
  assert.deepEqual(await db.zrangebyscore("board", "-inf", "+inf", { offset: 1, count: 2 }), ["alice", "bob"]);
  assert.deepEqual(await db.zrevrangebyscore("board", "+inf", 20), ["carol", "erin", "bob"]);
  assert.deepEqual(await db.zrevrangebyscore("board", "(30", "(-5"), ["erin", "bob", "alice"]);
  assert.deepEqual(await db.zrangebyscore("board", 50, 60), []);
  assert.equal(await db.zcount("board", "(-5", 20), 3);
  await assert.rejects(db.zrangebyscore("board", "abc", 1), /min is not a float/);
});

test("negative, fractional and extreme scores keep numeric order", async (t) => {
  const { db } = await openDb(t);
  const scores = [-1e308, -2.5, -1, -0, 0.000001, 1, 1.5, 1e15, 1e308];
  for (const [index, score] of [...scores].reverse().entries()) await db.zset("n", `m${index}`, score);
  assert.deepEqual((await db.zrange("n", 0, -1, { withScores: true })).map((entry) => entry.score), scores.map((s) => (s === 0 ? 0 : s)));
  await assert.rejects(db.zset("n", "x", Infinity), /valid float/);
});

test("rank, card, incrby and range removal stay consistent with the index", async (t) => {
  const { db } = await openDb(t);
  await seed(db);
  assert.equal(await db.zrank("board", "dave"), 0);
  assert.equal(await db.zrank("board", "carol"), 4);
  assert.equal(await db.zrevrank("board", "carol"), 0);
  assert.equal(await db.zrevrank("board", "dave"), 4);
  assert.equal(await db.zrank("board", "nobody"), undefined);
  assert.equal(await db.zcard("board"), 5);

  assert.equal(await db.zincrby("board", "dave", 100), 95);
  assert.equal(await db.zincrby("board", "new", 1.5), 1.5);
  assert.deepEqual(await db.zrevrange("board", 0, 0), ["dave"]);
  assert.equal(await db.zscore("board", "dave"), 95);
  // Updating a score moves the member: the old index row is gone.
  assert.deepEqual(await db.zrangebyscore("board", -10, 0), []);

  assert.equal(await db.zremrangebyscore("board", 10, "(30"), 3);
  assert.deepEqual(await db.zrange("board", 0, -1), ["new", "carol", "dave"]);
  assert.equal(await db.zrem("board", "carol"), 1);
  assert.equal(await db.zcard("board"), 2);
  assert.equal(await db.del("board"), 1);
  assert.equal(await db.zcard("board"), 0);
  const report = await db.checkIntegrity();
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.orphanIndexRows, 0);
});

test("expired members leave ranges at once and their index rows are cleaned up", async (t) => {
  const { db } = await openDb(t, { ttl: { cleanupInterval: 20 } });
  await db.zset("ttl", "short", 1, { ttl: 40 });
  await db.zset("ttl", "long", 2);
  assert.deepEqual(await db.zrange("ttl", 0, -1), ["short", "long"]);
  await sleep(80);
  assert.deepEqual(await db.zrange("ttl", 0, -1), ["long"]);
  assert.equal(await db.zcard("ttl"), 1);
  await sleep(100);
  const report = await db.checkIntegrity();
  assert.equal(report.orphanIndexRows, 0, JSON.stringify(report));
  assert.equal(report.ok, true);
});

test("rename moves the index; names with ':' and '%' stay separate", async (t) => {
  const { db } = await openDb(t);
  await db.zset("a:b", "m", 1);
  await db.zset("a", "b:m", 2);
  await db.zset("a%3Ab", "x", 3);
  assert.deepEqual(await db.zrange("a:b", 0, -1), ["m"]);
  assert.deepEqual(await db.zrange("a", 0, -1), ["b:m"]);
  await db.rename("a:b", "c");
  assert.deepEqual(await db.zrange("c", 0, -1), ["m"]);
  assert.deepEqual(await db.zrange("a:b", 0, -1), []);
  assert.equal((await db.checkIntegrity()).ok, true);
});

test("a database written before the index gets it built once on open", async (t) => {
  const storagePath = tempDir();
  let db = await connect({ storagePath });
  await seed(db);
  await db.close();
  // Simulate a 0.4 database: no index rows, no marker.
  const raw = new Level(storagePath);
  await raw.open();
  const batch = raw.batch();
  for await (const key of raw.keys({ gte: "zs:", lt: "zs;" })) batch.del(key);
  batch.del("config:format:zset_index_v1");
  await batch.write();
  await raw.close();

  db = await connect({ storagePath });
  t.after(async () => {
    await db.close();
    require("node:fs").rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  assert.deepEqual(await db.zrange("board", 0, -1), ["dave", "alice", "bob", "erin", "carol"]);
  assert.equal((await db.checkIntegrity()).ok, true);
});

test("index rows are never listed as keys", async (t) => {
  const { db } = await openDb(t);
  await db.zset("visible", "m", 1);
  assert.deepEqual(await db.keys(), ["visible"]);
  const page = await db.getAllKeysPage({ limit: 100 });
  assert.ok(page.entries.every((entry) => !entry.key.startsWith("zs:")));
  assert.equal((await db.getAllKeys()).length, 1);
});
