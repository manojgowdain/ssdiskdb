const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { connect, openDb } = require("./helpers.cjs");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("every write inside MULTI is queued until EXEC", async (t) => {
  const { db } = await openDb(t);
  await db.multi();
  assert.equal(await db.incr("c"), "QUEUED");
  assert.equal(await db.hset("h", "f", 1), "QUEUED");
  assert.equal(await db.lpush("l", ["a"]), "QUEUED");
  assert.equal(await db.jsonset("j", { a: 1 }), "QUEUED");
  assert.equal(await db.expire("c", 60_000), "QUEUED");
  // Reads run at once and see nothing of the queued writes.
  assert.equal(await db.get("c"), undefined);
  assert.equal(await db.hget("h", "f"), undefined);
  const results = await db.exec();
  assert.equal(results.length, 5);
  assert.equal(results[0], 1);
  assert.equal(await db.get("c"), 1);
  assert.equal(await db.hget("h", "f"), 1);
  assert.deepEqual(await db.lrange("l", 0, -1), ["a"]);
  assert.deepEqual(await db.jsonget("j"), { a: 1 });
  assert.ok(await db.pttl("c") > 0);
});

test("DISCARD drops every queued write", async (t) => {
  const { db } = await openDb(t);
  await db.multi();
  await db.set("k", "v");
  await db.sadd("s", ["x"]);
  await db.discard();
  assert.equal(await db.get("k"), undefined);
  assert.deepEqual(await db.smembers("s"), []);
  assert.equal(await db.set("k", "now"), 1, "writes after DISCARD run immediately");
});

test("a local MULTI does not capture a remote client's writes", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("app", { apiKey: "app-api-key-1" });
  const remote = await connect({ remoteUrl: `http://127.0.0.1:${port}`, apiKey: "app-api-key-1", serverId: "app" });
  t.after(() => remote.close());
  await db.multi();
  assert.equal(await remote.set("k", "v"), 1);
  assert.equal(await remote.hset("h", "f", "x"), 1);
  await db.discard();
  assert.equal(await remote.get("k"), "v");
  assert.equal(await remote.hget("h", "f"), "x");
});
