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

async function centralServer(t) {
  const port = await freePort();
  const { db } = await openDb(t, { startDashboard: true, dashboardPort: port });
  db.config.upsertServer("edge-http", { apiKey: "edge-http-key-1" });
  db.config.upsertServer("edge-grpc", { apiKey: "edge-grpc-key-1" });
  const grpcAddress = await db.startGrpcServer({ host: "127.0.0.1", port: 0 });
  const http = await connect(`ssdiskdb://edge-http-key-1@127.0.0.1:${port}/edge-http`);
  const grpc = await connect(`ssdiskdb+grpc://edge-grpc-key-1@${grpcAddress}/edge-grpc`);
  t.after(async () => { await http.close(); await grpc.close(); });
  return { db, port, http, grpc };
}

// One call per feature family; every transport must give the local answer.
async function exerciseEveryFamily(db) {
  const out = {};
  out.setnx = [await db.setnx("nx", 1), await db.setnx("nx", 2)];
  await db.set("s", "ab"); out.append = await db.append("s", "c"); out.strlen = await db.strlen("s");
  out.counters = [await db.incr("c"), await db.incrby("c", 4), await db.decr("c")];
  await db.hmset("h", { a: 1, b: 2 }); out.hgetall = await db.hgetall("h"); out.hlen = await db.hlen("h");
  await db.zset("z", "m1", 2); await db.zset("z", "m2", 1); out.zrange = await db.zrange("z", 0, -1); out.zcard = await db.zcard("z");
  await db.rpush("l", ["x", "y"]); out.lrange = await db.lrange("l", 0, -1);
  await db.sadd("st", ["a", "b", "a"]); out.smembers = (await db.smembers("st")).sort();
  await db.setbit("b", 3, 1); out.getbit = await db.getbit("b", 3); out.bitcount = await db.bitcount("b");
  await db.pfadd("p", ["a", "b"]); out.pfcount = await db.pfcount(["p"]);
  await db.geoadd("g", [{ longitude: -122.4194, latitude: 37.7749, member: "sf" }, { longitude: -122.2711, latitude: 37.8044, member: "oak" }]);
  out.geodist = Math.round(await db.geodist("g", "sf", "oak", "km"));
  await db.xadd("x", { a: 1 }); out.xrangeLength = (await db.xrange("x")).length;
  await db.jsonset("j", { a: { b: 1 } }); out.jsonget = await db.jsonget("j", "$.a.b");
  await db.set("t", 1); await db.pexpire("t", 60_000); out.pttlPositive = (await db.pttl("t")) > 0;
  out.type = await db.type("h");
  out.missing = await db.get("missing");
  out.mget = await db.mget(["s", "missing"]);
  return out;
}

test("every feature family gives the local answer over HTTP and gRPC", async (t) => {
  const { http, grpc } = await centralServer(t);
  const { db: local } = await openDb(t);
  const expected = await exerciseEveryFamily(local);
  assert.deepEqual(await exerciseEveryFamily(http), expected);
  assert.deepEqual(await exerciseEveryFamily(grpc), expected);
});

test("Buffers and omitted optional arguments survive the remote transports", async (t) => {
  const { http, grpc } = await centralServer(t);
  for (const remote of [http, grpc]) {
    await remote.set("buf", Buffer.from([0, 1, 255]));
    assert.deepEqual(await remote.get("buf"), Buffer.from([0, 1, 255]));
    assert.deepEqual(await remote.mget(["absent"]), [undefined]);
  }
});

test("a transaction on the server process does not capture remote writes", async (t) => {
  const { db, http, grpc } = await centralServer(t);
  await db.multi();
  try {
    assert.equal(await http.set("during", "http"), 1);
    assert.equal(await grpc.set("during", "grpc"), 1);
  } finally {
    await db.discard();
  }
  assert.equal(await http.get("during"), "http");
  assert.equal(await grpc.get("during"), "grpc");
});

test("the remote transports reject invalid requests the same way", async (t) => {
  const { http, grpc } = await centralServer(t);
  for (const remote of [http, grpc]) {
    await assert.rejects(remote.batch([{ type: "nuke", key: "x" }]));
    await assert.rejects(remote.scan({ limit: 0 }));
  }
});

test("callOperation validates the method, the arguments and confirmation", async (t) => {
  const { callOperation, OperationError } = require("../dist/cjs/core/service.js");
  const { db } = await openDb(t);
  await assert.rejects(callOperation(db, "constructor", []), (e) => e instanceof OperationError && e.status === 400);
  await assert.rejects(callOperation(db, "get", "k"), (e) => e instanceof OperationError && e.status === 400);
  await assert.rejects(callOperation(db, "set", ["k", 1], { readOnly: true }), (e) => e.status === 403);
  await assert.rejects(callOperation(db, "flush", [], { requireConfirmation: true }), (e) => e.status === 400);
  assert.equal(await callOperation(db, "set", ["k", 1]), 1);
  assert.equal(await callOperation(db, "get", ["k"], { readOnly: true }), 1);
});
