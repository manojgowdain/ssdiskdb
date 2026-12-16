const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { openDb } = require("./helpers.cjs");

test("core string and key-management operations", async (t) => {
  const { db } = await openDb(t);

  assert.equal(await db.setnx("lock", "held"), 1);
  assert.equal(await db.setnx("lock", "changed"), 0);
  assert.equal(await db.get("lock"), "held");

  assert.equal(await db.getset("lock", "new-value"), "held");
  assert.equal(await db.append("text", "hello"), 5);
  assert.equal(await db.append("text", " world"), 11);
  assert.equal(await db.strlen("text"), 11);
  assert.equal(await db.get("text"), "hello world");

  await db.set("counter", 10);
  assert.equal(await db.incrby("counter", 5), 15);
  assert.equal(await db.decr("counter"), 14);
  assert.equal(await db.decrby("counter", 4), 10);

  await db.set("temporary", "yes");
  assert.equal(await db.pexpire("temporary", 5000), true);
  assert.ok((await db.pttl("temporary")) >= 0);
  assert.equal(await db.type("temporary"), "string");
  assert.equal(await db.expireat("temporary", Date.now() - 1000), true);
  assert.equal(await db.get("temporary"), undefined);

  await db.set("source", "value");
  await db.rename("source", "destination");
  assert.equal(await db.get("source"), undefined);
  assert.equal(await db.get("destination"), "value");
  assert.equal(await db.renamenx("destination", "destination"), false);
  assert.equal(await db.renamenx("destination", "other"), true);

  await db.set("item:1", 1);
  await db.set("item:2", 2);
  assert.deepEqual((await db.keys("item:*")).sort(), ["item:1", "item:2"]);
  assert.equal(await db.dbsize() >= 2, true);
  assert.equal(typeof await db.randomkey(), "string");
});

test("hash, list, set, and sorted-set parity operations", async (t) => {
  const { db } = await openDb(t);

  await db.hmset("profile", { name: "Ada", city: "London" });
  assert.equal(await db.hlen("profile"), 2);
  assert.deepEqual(await db.hmget("profile", ["name", "missing"]), ["Ada", undefined]);
  assert.deepEqual(await db.hgetall("profile"), { name: "Ada", city: "London" });
  assert.equal(await db.hexists("profile", "name"), true);
  assert.equal(await db.hincrby("stats", "count", 3), 3);
  assert.equal(await db.hincrby("stats", "count", 2), 5);

  assert.equal(await db.rpush("queue", ["a", "b"]), 2);
  assert.equal(await db.lpush("queue", ["x", "y"]), 4);
  assert.deepEqual(await db.lrange("queue", 0, -1), ["y", "x", "a", "b"]);
  assert.equal(await db.lpop("queue"), "y");
  assert.equal(await db.rpop("queue"), "b");
  assert.equal(await db.llen("queue"), 2);
  assert.equal(await db.lindex("queue", -1), "a");

  assert.equal(await db.sadd("roles", ["admin", "editor"]), 2);
  assert.equal(await db.sadd("roles", ["admin", "viewer"]), 1);
  assert.equal(await db.scard("roles"), 3);
  assert.equal(await db.sismember("roles", "editor"), true);
  assert.equal(await db.srem("roles", ["editor", "missing"]), 1);
  assert.deepEqual((await db.smembers("roles")).sort(), ["admin", "viewer"]);

  await db.zset("rank", "a", 10);
  await db.zset("rank", "b", 5);
  await db.zset("rank", "c", 10);
  assert.deepEqual(await db.zrange("rank", 0, -1), ["b", "a", "c"]);
  assert.equal(await db.zrank("rank", "a"), 1);
  assert.equal(await db.zscore("rank", "b"), 5);
  assert.equal(await db.zcard("rank"), 3);
  assert.equal(await db.zrem("rank", "b"), 1);
  assert.equal(await db.zcard("rank"), 2);
});

test("MULTI EXEC WATCH and in-process Pub/Sub", async (t) => {
  const { db } = await openDb(t);

  await db.watch(["counter"]);
  await db.multi();
  await db.set("counter", 1);
  await db.incr("counter", 2);
  const executed = await db.exec();
  assert.deepEqual(executed, [1, 3]);
  assert.equal(await db.get("counter"), 3);

  await db.watch(["watched"]);
  await db.set("watched", "external-change");
  await db.multi();
  await db.set("watched", "queued");
  await assert.rejects(db.exec(), /aborted|changed/i);

  const messages = [];
  await db.subscribe("updates", (message) => messages.push(message));
  await db.psubscribe("up*", (channel, message) => messages.push(`${channel}:${message}`));
  assert.equal(await db.publish("updates", "hello"), 2);
  assert.deepEqual(messages, ["hello", "updates:hello"]);
  assert.deepEqual(await db.pubsubChannels("up*"), ["updates"]);
  assert.equal(await db.pubsubNumsub("updates"), 1);
  await db.unsubscribe("updates");
  await db.punsubscribe("up*");
});

test("bitmap, HyperLogLog, geospatial, stream, and JSON types", async (t) => {
  const { db } = await openDb(t);

  assert.equal(await db.setbit("bits", 1, 1), 0);
  assert.equal(await db.setbit("bits", 7, 1), 0);
  assert.equal(await db.getbit("bits", 1), 1);
  assert.equal(await db.bitcount("bits"), 2);
  assert.equal(await db.bitfield("bits", [
    { operation: "GET", offset: 0 },
    { operation: "SET", offset: 2, value: 1 }
  ]).then((values) => values.length), 2);

  assert.equal(await db.pfadd("visitors", ["a", "b", "c"]), 1);
  assert.equal(await db.pfcount(["visitors"]), 3);
  assert.equal(await db.pfadd("secondary", ["c", "d"]), 1);
  assert.equal(await db.pfmerge("merged", ["visitors", "secondary"]), 4);
  assert.equal(await db.pfcount(["merged"]), 4);

  await db.geoadd("places", [
    { longitude: 77.5946, latitude: 12.9716, member: "Bangalore" },
    { longitude: 72.8777, latitude: 19.0760, member: "Mumbai" }
  ]);
  assert.ok((await db.geodist("places", "Bangalore", "Mumbai", "km")) > 800);
  assert.deepEqual(await db.geosearch("places", 77.5946, 12.9716, 100, "km"), ["Bangalore"]);

  const id = await db.xadd("orders", { customer: "Ada", total: 42 });
  assert.match(id, /^\d+-\d+$/);
  assert.equal((await db.xrange("orders")).length, 1);
  assert.equal((await db.xread({ orders: "0" }))[0].key, "orders");

  await db.jsonset("product", { name: "SSD", stock: 3 });
  assert.equal(await db.jsonget("product", "$.name"), "SSD");
  await db.jsonset("product", 4, "$.stock");
  assert.equal(await db.jsonget("product", "$.stock"), 4);
  assert.equal(await db.jsondel("product", "$.stock"), 1);
  assert.equal(await db.jsonget("product", "$.stock"), undefined);
});

test("RESP TCP listener accepts Redis-style commands", async (t) => {
  const { db } = await openDb(t);
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0 });
  const port = Number(address.substring(address.lastIndexOf(":") + 1));
  t.after(async () => {
    await db.close();
  });

  const socket = net.createConnection({ host: "127.0.0.1", port });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  const send = (parts) => new Promise((resolve, reject) => {
    let response = "";
    const onData = (chunk) => {
      response += chunk.toString();
      socket.off("data", onData);
      resolve(response);
    };
    socket.on("data", onData);
    socket.once("error", reject);
    socket.write(`*${parts.length}\r\n${parts.map((part) => `$${Buffer.byteLength(part)}\r\n${part}\r\n`).join("")}`);
  });

  assert.equal(await send(["PING"]), "+PONG\r\n");
  assert.equal(await send(["SET", "resp-key", "ok"]), "+OK\r\n");
  assert.equal(await send(["GET", "resp-key"]), "$2\r\nok\r\n");
  assert.equal(await send(["INCRBY", "resp-counter", "3"]), ":3\r\n");
  const expectedPipelineResponse = "+OK\r\n$7\r\nordered\r\n";
  const pipelinedResponse = new Promise((resolve, reject) => {
    let response = "";
    const onData = (chunk) => {
      response += chunk.toString();
      if (response.length >= expectedPipelineResponse.length) {
        socket.off("data", onData);
        resolve(response);
      }
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
  socket.write(
    `*3\r\n$3\r\nSET\r\n$8\r\npipeline\r\n$7\r\nordered\r\n` +
    `*2\r\n$3\r\nGET\r\n$8\r\npipeline\r\n`
  );
  assert.equal(await pipelinedResponse, expectedPipelineResponse);
  socket.destroy();
});

test("RESP listener requires TLS and authentication for non-loopback binds", async (t) => {
  const { db } = await openDb(t);
  await assert.rejects(
    db.startRespServer({ host: "0.0.0.0", port: 0 }),
    /password and TLS/
  );
  await assert.rejects(
    db.startRespServer({
      host: "127.0.0.1",
      tls: { key: "", cert: "", requestClientCertificate: true, rejectUnauthorized: false }
    }),
    /cannot disable client certificate validation/
  );

  const address = await db.startRespServer({ host: "127.0.0.1", port: 0, password: "test-secret" });
  const port = Number(address.substring(address.lastIndexOf(":") + 1));
  const socket = net.createConnection({ host: "127.0.0.1", port });
  t.after(() => socket.destroy());
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });

  const send = (parts) => new Promise((resolve, reject) => {
    const onData = (chunk) => {
      socket.off("data", onData);
      resolve(chunk.toString());
    };
    socket.on("data", onData);
    socket.once("error", reject);
    socket.write(`*${parts.length}\r\n${parts.map((part) => `$${Buffer.byteLength(part)}\r\n${part}\r\n`).join("")}`);
  });

  assert.match(await send(["GET", "private"]), /NOAUTH/);
  assert.match(await send(["AUTH", "wrong"]), /invalid username-password/);
  assert.equal(await send(["AUTH", "test-secret"]), "+OK\r\n");
  assert.equal(await send(["SET", "private", "value"]), "+OK\r\n");
  socket.destroy();
});
