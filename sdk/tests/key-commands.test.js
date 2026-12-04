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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One key of every non-string type, named after its type. */
async function seedEveryType(db) {
  await db.lpush("list", ["a"]);
  await db.hset("hash", "a", 1);
  await db.hset("hash", "b:c", 2);
  await db.zset("zset", "m", 1);
  await db.jsonset("json", { a: 1 });
  await db.sadd("set", ["x"]);
  await db.xadd("stream", { a: 1 });
  await db.geoadd("geo", [{ longitude: 13.4, latitude: 52.5, member: "berlin" }]);
  await db.pfadd("pf", ["x"]);
  return ["list", "hash", "zset", "json", "set", "stream", "geo", "pf"];
}

test("expire, pexpire, ttl, pttl and persist act on a key of every type", async (t) => {
  const { db } = await openDb(t);
  for (const key of await seedEveryType(db)) {
    assert.equal(await db.ttl(key), -1, key);
    assert.equal(await db.expire(key, 60_000), true, key);
    const left = await db.pttl(key);
    assert.ok(left > 0 && left <= 60_000, `${key}: ${left}`);
    assert.equal(await db.pexpire(key, 120_000), true, key);
    assert.ok(await db.ttl(key) > 60_000, key);
    assert.equal(await db.persist(key), true, key);
    assert.equal(await db.ttl(key), -1, key);
    assert.equal(await db.persist(key), false, key);
  }
  assert.equal(await db.ttl("missing"), -2);
  assert.equal(await db.expire("missing", 1000), false);
  assert.equal(await db.persist("missing"), false);
});

test("a hash or list given an expiry disappears with all of its fields", async (t) => {
  const { db } = await openDb(t);
  await seedEveryType(db);
  assert.equal(await db.pexpire("hash", 40), true);
  assert.equal(await db.pexpire("list", 40), true);
  await sleep(120);
  assert.equal(await db.type("hash"), "none");
  assert.deepEqual(await db.hgetall("hash"), {});
  assert.equal(await db.exists("list"), false);
  assert.equal(await db.expireat("zset", Date.now() - 1), true, "a past timestamp deletes the key");
  assert.equal(await db.type("zset"), "none");
  assert.equal(await db.expireat("zset", Date.now() - 1), false);
});

test("a hash's TTL is how long until its last field expires", async (t) => {
  const { db } = await openDb(t);
  await db.hset("h", "short", 1, { ttl: 10_000 });
  await db.hset("h", "long", 2, { ttl: 50_000 });
  const left = await db.pttl("h");
  assert.ok(left > 10_000 && left <= 50_000, String(left));
  await db.hset("h", "forever", 3);
  assert.equal(await db.pttl("h"), -1, "a field without expiry keeps the key alive");
});

test("exists sees a key of every type", async (t) => {
  const { db } = await openDb(t);
  for (const key of await seedEveryType(db)) assert.equal(await db.exists(key), true, key);
  assert.equal(await db.exists("missing"), false);
});

test("rename moves a key of any type with its expiry, replacing the destination", async (t) => {
  const { db } = await openDb(t);
  await db.hset("src", "a", 1);
  await db.hset("src", "b:c", 2);
  await db.expire("src", 60_000);
  await db.set("dst", "old string");
  await db.lpush("dst", ["old list"]);
  await db.rename("src", "dst");
  assert.deepEqual(await db.hgetall("dst"), { a: 1, "b:c": 2 });
  assert.equal(await db.type("dst"), "hash");
  assert.equal(await db.get("dst"), undefined, "the destination's old value is gone");
  assert.deepEqual(await db.lrange("dst", 0, -1), []);
  assert.equal(await db.exists("src"), false);
  assert.ok(await db.pttl("dst") > 0, "the expiry moves with the key");

  await db.lpush("q", ["a", "b"]);
  await db.rename("q", "q:2");
  assert.deepEqual(await db.lrange("q:2", 0, -1), ["b", "a"]);
  await assert.rejects(db.rename("missing", "x"), /no such key/);

  assert.equal(await db.renamenx("q:2", "dst"), false, "the destination exists as a hash");
  assert.equal(await db.renamenx("q:2", "q:3"), true);
  assert.equal(await db.type("q:3"), "list");
});

test("del with a type removes only that type of a shared name", async (t) => {
  const { db } = await openDb(t);
  await db.set("both", "s");
  await db.lpush("both", ["x"]);
  assert.equal(await db.del("both", { type: "string" }), 1);
  assert.equal(await db.get("both"), undefined);
  assert.equal(await db.type("both"), "list");
  assert.equal(await db.del("both", { type: "string" }), 0);
  await assert.rejects(db.del("both", { type: "bogus" }), TypeError);
  assert.equal(await db.del("both"), 1);
  assert.equal(await db.type("both"), "none");
});

test("key commands of every type work over HTTP RPC and gRPC", async (t) => {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("kc-app", { apiKey: "kc-app-key-123" });
  const grpcAddress = await db.startGrpcServer({ host: "127.0.0.1", port: 0 });
  const remotes = [
    await connect({ remoteUrl: `http://127.0.0.1:${port}`, apiKey: "kc-app-key-123", serverId: "kc-app" }),
    await connect({ grpcTarget: grpcAddress, apiKey: "kc-app-key-123", serverId: "kc-app" })
  ];
  t.after(() => Promise.all(remotes.map((remote) => remote.close())));
  for (const remote of remotes) {
    await remote.set("shared", "s");
    await remote.hset("shared", "f", 1);
    assert.equal(await remote.expire("shared", 60_000), true);
    assert.ok(await remote.pttl("shared") > 0);
    assert.equal(await remote.del("shared", { type: "string" }), 1);
    assert.equal(await remote.type("shared"), "hash");
    await remote.rename("shared", "moved");
    assert.deepEqual(await remote.hgetall("moved"), { f: 1 });
    assert.equal(await remote.del("moved"), 1);
    await assert.rejects(remote.rename("missing", "x"), /no such key/, "a caller's mistake is reported, not hidden as a server fault");
    await remote.xadd("feed", { n: 1 });
    assert.deepEqual((await remote.xread({ feed: "0" }, 10)).map((stream) => stream.key), ["feed"], "xread names the stream as the caller did");
  }
});
