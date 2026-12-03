const test = require("node:test");
const assert = require("node:assert/strict");
const { openDb } = require("./helpers.cjs");

test("documented client and advanced API examples run with their stated results", async (t) => {
  const { db } = await openDb(t);

  await db.set("user:42", { name: "Ada", active: true }, { ttl: 30_000 });
  assert.deepEqual(await db.get("user:42"), { name: "Ada", active: true });
  assert.equal(await db.del("user:42"), 1);

  await db.hmset("user:42", { name: "Ada", city: "London" });
  assert.equal(await db.hget("user:42", "name"), "Ada");
  assert.deepEqual(await db.hmget("user:42", ["name", "city"]), ["Ada", "London"]);

  assert.equal(await db.rpush("jobs", ["one", "two"]), 2);
  assert.equal(await db.lpush("jobs", ["urgent"]), 3);
  assert.equal(await db.lpop("jobs"), "urgent");
  assert.deepEqual(await db.lrange("jobs", 0, -1), ["one", "two"]);
  assert.equal(await db.sadd("roles", ["reader", "writer"]), 2);
  assert.equal(await db.sismember("roles", "writer"), true);

  assert.equal(await db.setbit("flags", 5, 1), 0);
  assert.equal(await db.getbit("flags", 5), 1);
  assert.deepEqual(await db.bitfield("flags", [
    { operation: "GET", offset: 5 },
    { operation: "SET", offset: 6, value: 1 },
    { operation: "INCRBY", offset: 5, value: 2 }
  ]), [1, 0, 3]);
  assert.equal(await db.getbit("flags", 5), 1);
  assert.equal(await db.pfadd("visitors", ["user-1", "user-2"]), 1);
  assert.equal(await db.pfcount(["visitors"]), 2);
  assert.equal(await db.geoadd("places", [
    { longitude: -0.1276, latitude: 51.5072, member: "London" }
  ]), 1);
  assert.deepEqual(await db.geosearch("places", -0.12, 51.50, 5, "km"), ["London"]);

  const streamId = await db.xadd("events", { kind: "created" });
  assert.deepEqual(await db.xrange("events", "-", "+", 100), [
    { id: streamId, fields: { kind: "created" } }
  ]);
  assert.deepEqual(await db.xread({ events: "0" }, 100), [
    { key: "events", entries: [{ id: streamId, fields: { kind: "created" } }] }
  ]);
  assert.equal(await db.jsonset("profile", { name: "Ada" }), true);
  assert.equal(await db.jsonget("profile", "$.name"), "Ada");
  assert.equal(await db.jsondel("profile", "$.name"), 1);
});
