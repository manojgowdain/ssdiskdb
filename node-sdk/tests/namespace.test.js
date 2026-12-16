const test = require("node:test");
const assert = require("node:assert/strict");
const { scopedClient } = require("../dist/cjs/core/namespace.js");
const { openDb } = require("./helpers.cjs");

test("namespaces isolate the same logical key across tenants", async (t) => {
  const { db } = await openDb(t);
  const a = scopedClient(db, "namespace-a");
  const b = scopedClient(db, "namespace-b");

  await a.set("user:1", "from-a");
  await b.set("user:1", "from-b");
  assert.equal(await a.get("user:1"), "from-a");
  assert.equal(await b.get("user:1"), "from-b");
  assert.equal(await a.exists("user:1"), true);
  assert.equal(await db.get("user:1"), undefined);

  await a.set("ttl-key", "x", { ttl: 8_000 });
  assert.ok((await a.ttl("ttl-key")) >= 0);
  assert.equal(await b.ttl("ttl-key"), -2);

  await a.hset("profile", "role", "admin");
  assert.equal(await a.hget("profile", "role"), "admin");
  assert.equal(await b.hget("profile", "role"), undefined);

  await a.zset("scores", "m1", 2);
  assert.equal(await a.zget("scores", "m1"), 2);
  assert.equal(await b.zget("scores", "m1"), undefined);

  await a.mset([["batch-a", 1]]);
  await b.mset([["batch-a", 2]]);
  assert.deepEqual(await a.mget(["batch-a"]), [1]);
  assert.deepEqual(await b.mget(["batch-a"]), [2]);

  const scanned = await a.scan({ prefix: "user:", limit: 10 });
  assert.equal(scanned.entries.some((entry) => entry.value === "from-a"), true);
  assert.equal(scanned.entries.some((entry) => entry.value === "from-b"), false);

  await a.del("user:1");
  assert.equal(await a.get("user:1"), undefined);
  assert.equal(await b.get("user:1"), "from-b");
});

test("key pages and flush cover advanced namespaced structures without touching other tenants", async (t) => {
  const { db } = await openDb(t);
  const a = scopedClient(db, "advanced-a");
  const b = scopedClient(db, "advanced-b");

  await a.lpush("queue", ["a"]);
  await a.sadd("roles", ["reader"]);
  await a.pfadd("members", ["alice"]);
  await a.geoadd("places", [{ longitude: 1, latitude: 2, member: "home" }]);
  await a.xadd("events", { type: "created" });
  await a.jsonset("document", { active: true });
  await b.lpush("queue", ["b"]);
  await b.pfadd("members", ["bob"]);

  const page = await a.getAllKeysPage({ limit: 20 });
  assert.deepEqual(new Set(page.entries.map((entry) => entry.key.split(":")[0])),
    new Set(["l", "st", "pf", "geo", "x", "json"]));
  assert.ok(page.entries.every((entry) => !entry.key.includes("advanced-a")));

  await a.flush();
  assert.deepEqual((await a.getAllKeysPage({ limit: 20 })).entries, []);
  const remaining = await b.getAllKeysPage({ limit: 20 });
  assert.equal(remaining.entries.length, 2);
  assert.equal((await db.getAllKeysPage({ namespace: "Local", limit: 20 })).entries.length, 0);
});

test("a scoped xread returns stream names as the tenant wrote them", async (t) => {
  const { db } = await openDb(t);
  const a = scopedClient(db, "namespace-a");
  const first = await a.xadd("events", { n: 1 });
  await a.xadd("events", { n: 2 });
  const read = await a.xread({ events: "0" }, 10);
  assert.deepEqual(read.map((stream) => stream.key), ["events"]);
  assert.equal(read[0].entries.length, 2);
  assert.deepEqual((await a.xread({ events: first }, 10))[0].entries.map((entry) => entry.fields.n), [2]);
});

test("a scoped key-page search finds hash and sorted-set names containing ':'", async (t) => {
  const { db } = await openDb(t);
  const a = scopedClient(db, "namespace-a");
  await a.hset("app:user", "name", "Ada");
  await a.zset("app:scores", "ada", 1);
  await a.set("app:flag", 1);
  const keys = (await a.getAllKeysPage({ search: "app:", limit: 50 })).entries.map((entry) => entry.key);
  assert.equal(keys.length, 3, JSON.stringify(keys));
});
