const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { openDb } = require("./helpers.cjs");

const NOT_INTEGER = /ERR value is not an integer or out of range/;

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("counters refuse non-integer values and amounts, leaving the value as it was", async (t) => {
  const { db } = await openDb(t);
  await db.set("doc", { important: true });
  await assert.rejects(db.incr("doc"), NOT_INTEGER);
  assert.deepEqual(await db.get("doc"), { important: true });
  await db.set("word", "abc");
  await assert.rejects(db.incrby("word", 1), NOT_INTEGER);
  assert.equal(await db.get("word"), "abc");
  await db.set("float", 1.5);
  await assert.rejects(db.incr("float"), NOT_INTEGER);

  await assert.rejects(db.incr("c", "5"), TypeError);
  await assert.rejects(db.incrby("c", 1.5), TypeError);
  await assert.rejects(db.decrby("c", Number.NaN), TypeError);
  await assert.rejects(db.decr("c", Infinity), TypeError);
  assert.equal(await db.get("c"), undefined);

  await db.set("big", Number.MAX_SAFE_INTEGER);
  await assert.rejects(db.incr("big"), /overflow/);
  assert.equal(await db.get("big"), Number.MAX_SAFE_INTEGER);

  // Integers stored as numbers or digit strings still count.
  await db.set("n", "41");
  assert.equal(await db.incr("n"), 42);
  assert.equal(await db.decrby("n", 2), 40);
  await assert.rejects(db.hincrby("h", "f", 0.5), TypeError);
});

test("sorted-set scores must be finite numbers", async (t) => {
  const { db } = await openDb(t);
  for (const score of ["abc", Number.NaN, Infinity, "1"]) await assert.rejects(db.zset("z", "m", score), TypeError, String(score));
  assert.equal(await db.zcard("z"), 0);
  assert.equal(await db.zset("z", "m", -2.5), 1);
});

test("geo coordinates must be inside the Web Mercator range", async (t) => {
  const { db } = await openDb(t);
  for (const [longitude, latitude] of [[0, 100], [0, -85.06], [181, 0], [-180.1, 0]]) {
    await assert.rejects(db.geoadd("g", [{ longitude, latitude, member: "x" }]), RangeError, `${longitude},${latitude}`);
  }
  assert.equal(await db.geoadd("g", [{ longitude: 180, latitude: 85.05112878, member: "edge" }]), 1);
});

test("bit offsets are bounded by limits.maxBitOffset (8 MB of bits by default)", async (t) => {
  const { db } = await openDb(t);
  await assert.rejects(db.setbit("b", 2 ** 26, 1), RangeError);
  await assert.rejects(db.getbit("b", 2 ** 32), RangeError);
  await assert.rejects(db.bitfield("b", [{ operation: "SET", offset: 2 ** 26, value: 1 }]), RangeError);
  assert.equal(await db.setbit("b", 2 ** 26 - 1, 1), 0);

  const { db: roomy } = await openDb(t, { limits: { maxBitOffset: 2 ** 27 } });
  assert.equal(await roomy.setbit("b", 2 ** 26, 1), 0);
  assert.equal(await roomy.getbit("b", 2 ** 26), 1);
});

test("invalid input over the HTTP RPC is a 400", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("val-app", { apiKey: "val-app-key-1" });
  const rpc = (action, args) => fetch(`http://127.0.0.1:${port}/api/rpc`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": "val-app-key-1", "X-Server-Id": "val-app" },
    body: JSON.stringify({ action, args })
  });
  await rpc("set", ["doc", { a: 1 }]);
  for (const [action, args] of [
    ["incr", ["doc"]],
    ["incrby", ["c", 1.5]],
    ["zset", ["z", "m", "abc"]],
    ["geoadd", ["g", [{ longitude: 0, latitude: 100, member: "x" }]]],
    ["setbit", ["b", 2 ** 26, 1]]
  ]) {
    assert.equal((await rpc(action, args)).status, 400, action);
  }
});
