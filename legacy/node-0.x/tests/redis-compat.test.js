// The commands and connection features Redis applications rely on, over a real client.
const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: sleep } = require("node:timers/promises");
const { createClient } = require("redis");
const { openDb } = require("./helpers.cjs");

// Waits until check() is true, for messages that arrive on another connection.
async function eventually(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return;
    await sleep(10);
  }
}

async function setup(t, { RESP = 2, server = {} } = {}) {
  const { db } = await openDb(t);
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0, ...server });
  const open = async (auth = "") => {
    const redis = createClient({ url: `redis://${auth}${address}`, RESP, socket: { reconnectStrategy: false } });
    redis.on("error", () => {});
    await redis.connect();
    t.after(() => { if (redis.isOpen) redis.destroy(); });
    return redis;
  };
  return { db, open, redis: server.password ? undefined : await open() };
}

for (const RESP of [2, 3]) {
  test(`RESP${RESP}: every data type answers in the shape the client expects`, async (t) => {
    const { redis } = await setup(t, { RESP });
    await redis.hSet("h", { a: "1", b: "2" });
    assert.deepEqual({ ...(await redis.hGetAll("h")) }, { a: "1", b: "2" });
    await redis.zAdd("z", [{ score: 1.5, value: "a" }, { score: 2, value: "b" }]);
    assert.equal(await redis.zScore("z", "a"), 1.5);
    assert.equal(await redis.zScore("z", "none"), null);
    assert.deepEqual(await redis.zRangeWithScores("z", 0, -1), [{ value: "a", score: 1.5 }, { value: "b", score: 2 }]);
    assert.deepEqual(await redis.zmScore("z", ["b", "none"]), [2, null]);
    assert.deepEqual({ ...(await redis.zPopMin("z")) }, { value: "a", score: 1.5 });
    assert.deepEqual(await redis.zPopMaxCount("z", 5), [{ value: "b", score: 2 }]);
    await redis.sAdd("s", ["x", "y"]);
    assert.deepEqual([...(await redis.sMembers("s"))].sort(), ["x", "y"]);
    assert.equal(await redis.get("missing"), null);
    const id = await redis.xAdd("events", "*", { type: "login", user: "7" });
    assert.deepEqual((await redis.xRange("events", "-", "+")).map((entry) => [entry.id, { ...entry.message }]), [[id, { type: "login", user: "7" }]]);
    const read = await redis.xRead({ key: "events", id: "0" });
    assert.equal(read[0].name, "events");
    assert.equal(read[0].messages[0].id, id);
    assert.deepEqual({ ...(await redis.configGet("databases")) }, { databases: "1" });
  });
}

test("Pub/Sub: channels, patterns, binary-safe unsubscribe, and the native API on the other end", async (t) => {
  for (const RESP of [2, 3]) {
    const { db, redis, open } = await setup(t, { RESP });
    const subscriber = await open();
    const seen = [];
    await subscriber.subscribe("news", (message, channel) => seen.push([channel, message]));
    await subscriber.pSubscribe("user:*", (message, channel) => seen.push([channel, message]));
    assert.equal(await redis.publish("news", "one"), 1);
    assert.equal(await redis.publish("user:7", "two"), 1);
    assert.equal(await db.publish("news", "native"), 1);
    await eventually(() => seen.length >= 3);
    assert.deepEqual(seen, [["news", "one"], ["user:7", "two"], ["news", "native"]]);
    assert.deepEqual(await redis.pubSubChannels(), ["news"]);
    await subscriber.unsubscribe("news");
    assert.equal(await redis.publish("news", "gone"), 0);
    subscriber.destroy();
    await eventually(async () => (await redis.publish("user:7", "probe")) === 0);
    assert.equal(await redis.publish("user:7", "gone"), 0, "a closed connection leaves no subscription behind");
  }
});

test("WATCH: EXEC is refused after another connection changes the key, and runs otherwise", async (t) => {
  const { db, redis, open } = await setup(t);
  const other = await open();
  await redis.set("balance", "10");
  await redis.watch("balance");
  await other.set("balance", "5");
  await assert.rejects(redis.multi().set("balance", "9").exec(), /watched keys/i);
  assert.equal(await redis.get("balance"), "5");
  await redis.watch("balance");
  assert.deepEqual(await redis.multi().incrBy("balance", 1).exec(), [6]);
  // Hash fields, expiry changes and native writes count as changes too.
  await db.hset("cart", "a", 1);
  await redis.watch("cart");
  await db.hset("cart", "b", 1);
  await assert.rejects(redis.multi().hSet("cart", "c", "1").exec(), /watched keys/i);
  await redis.watch("cart");
  await redis.unwatch();
  await db.hset("cart", "d", 1);
  await redis.multi().hSet("cart", "c", "1").exec();
});

test("EXEC runs alone: optimistic counters from many connections lose no update", async (t) => {
  const { open } = await setup(t);
  const clients = await Promise.all(Array.from({ length: 5 }, () => open()));
  await Promise.all(clients.map(async (client) => {
    for (let i = 0; i < 10; i++) {
      for (;;) {
        await client.watch("n");
        const next = Number(await client.get("n") ?? 0) + 1;
        try {
          await client.multi().set("n", String(next)).exec();
          break;
        } catch (error) {
          assert.match(error.message, /watched keys/i);
        }
      }
    }
  }));
  assert.equal(await clients[0].get("n"), "50");
});

test("blocking pops wake on a push, time out, and give each item to one consumer", async (t) => {
  const { db, redis, open } = await setup(t);
  const [a, b] = await Promise.all([open(), open()]);
  const started = Date.now();
  assert.equal(await a.blPop("jobs", 0.1), null);
  assert.ok(Date.now() - started >= 90);
  const both = Promise.all([a.blPop("jobs", 5), b.blPop("jobs", 5)]);
  await sleep(30);
  const pushed = Date.now();
  await redis.rPush("jobs", ["one", "two"]);
  assert.deepEqual((await both).map((item) => item.element).sort(), ["one", "two"]);
  assert.ok(Date.now() - pushed < 900, "woken by the push, not by the one-second recheck");
  assert.equal(await redis.lLen("jobs"), 0);

  const moved = a.blMove("from", "to", "LEFT", "RIGHT", 5);
  await sleep(30);
  await db.rpush("from", ["native"]);
  assert.equal(await moved, "native");
  assert.deepEqual(await redis.lRange("to", 0, -1), ["native"]);

  const popped = a.bzPopMin("board", 5);
  await sleep(30);
  await redis.zAdd("board", { score: 3, value: "m" });
  assert.deepEqual({ ...(await popped) }, { key: "board", value: "m", score: 3 });

  const entry = b.xRead({ key: "events", id: "$" }, { BLOCK: 5000 });
  await sleep(30);
  await redis.xAdd("events", "*", { k: "v" });
  assert.equal((await entry)[0].messages.length, 1);
});

test("a consumer that disconnects while blocked takes nothing", async (t) => {
  const { redis, open } = await setup(t);
  const consumer = await open();
  consumer.blPop("jobs", 0).catch(() => {});
  await sleep(50);
  consumer.destroy();
  await sleep(50);
  await redis.rPush("jobs", "kept");
  await sleep(50);
  assert.deepEqual(await redis.lRange("jobs", 0, -1), ["kept"]);
});

test("lists, sets, sorted sets and strings: the rest of the everyday commands", async (t) => {
  const { redis } = await setup(t);
  const run = (...args) => redis.sendCommand(args);
  await run("RPUSH", "l", "a", "b", "c", "b", "d");
  assert.equal(await run("LREM", "l", "-1", "b"), 1);
  assert.deepEqual(await run("LRANGE", "l", "0", "-1"), ["a", "b", "c", "d"]);
  assert.equal(await run("LINSERT", "l", "BEFORE", "c", "x"), 5);
  assert.equal(await run("LSET", "l", "-1", "z"), "OK");
  assert.equal(await run("LPOS", "l", "x"), 2);
  assert.equal(await run("LTRIM", "l", "1", "-1"), "OK");
  assert.deepEqual(await run("LPOP", "l", "2"), ["b", "x"]);
  assert.deepEqual(await run("RPOP", "l", "9"), ["z", "c"]);
  assert.equal(await run("EXISTS", "l"), 0);
  await assert.rejects(run("LSET", "l", "0", "v"), /no such key/);

  await run("SADD", "s1", "a", "b", "c");
  await run("SADD", "s2", "b", "c", "d");
  assert.deepEqual((await run("SINTER", "s1", "s2")).sort(), ["b", "c"]);
  assert.deepEqual(await run("SDIFF", "s1", "s2"), ["a"]);
  assert.equal(await run("SUNIONSTORE", "s3", "s1", "s2"), 4);
  assert.equal(await run("SINTERCARD", "2", "s1", "s2", "LIMIT", "1"), 1);
  assert.equal(await run("SMOVE", "s1", "s2", "a"), 1);
  assert.deepEqual(await run("SMISMEMBER", "s2", "a", "zz"), [1, 0]);
  assert.equal((await run("SPOP", "s3", "3")).length, 3);
  assert.equal(await run("SCARD", "s3"), 1);

  assert.equal(await run("ZADD", "z", "NX", "CH", "1", "a", "2", "b"), 2);
  assert.equal(await run("ZADD", "z", "GT", "CH", "0", "a", "5", "b"), 1);
  assert.equal(await run("ZADD", "z", "XX", "INCR", "4", "a"), "5");
  assert.equal(await run("ZADD", "z", "NX", "INCR", "4", "a"), null);
  await run("ZADD", "z2", "10", "a", "1", "c");
  assert.equal(await run("ZUNIONSTORE", "zu", "2", "z", "z2", "WEIGHTS", "1", "2", "AGGREGATE", "MAX"), 3);
  assert.deepEqual(await run("ZRANGE", "zu", "0", "-1", "WITHSCORES"), ["c", "2", "b", "5", "a", "20"]);
  assert.deepEqual(await run("ZRANGEBYLEX", "zu", "[b", "+"), ["c", "b"]);
  assert.equal(await run("ZREMRANGEBYRANK", "zu", "0", "1"), 2);

  assert.equal(await run("INCRBYFLOAT", "f", "0.1"), "0.1");
  assert.equal(await run("INCRBYFLOAT", "f", "0.2"), "0.3");
  await run("SET", "str", "Hello World");
  assert.equal(await run("GETRANGE", "str", "-5", "-1"), "World");
  assert.equal(await run("SETRANGE", "str", "6", "Redis"), 11);
  assert.equal(await run("GETDEL", "str"), "Hello Redis");
  assert.equal(await run("GET", "str"), null);
  assert.equal(await run("COPY", "z", "copy"), 1);
  assert.equal(await run("COPY", "z", "copy"), 0);
  await run("SET", "e", "v", "EXAT", String(Math.floor(Date.now() / 1000) + 100));
  assert.equal(await run("EXPIRE", "e", "50", "GT"), 0);
  assert.equal(await run("EXPIRE", "e", "500", "GT"), 1);
  assert.equal(await run("GETEX", "e", "PERSIST"), "v");
  assert.equal(await run("TTL", "e"), -1);
  await run("GEOADD", "g", "13.361389", "38.115556", "Palermo", "15.087269", "37.502669", "Catania");
  assert.equal(await run("GEODIST", "g", "Palermo", "Catania", "km"), "166.2743");
  assert.deepEqual(await run("GEOSEARCH", "g", "FROMLONLAT", "15", "37", "BYRADIUS", "200", "km", "ASC"), ["Catania", "Palermo"]);
  assert.equal(await run("JSON.SET", "doc", "$", '{"a":{"b":1}}'), "OK");
  assert.equal(await run("JSON.GET", "doc", "$.a.b"), "[1]");
  assert.equal(await run("JSON.GET", "doc", ".a"), '{"b":1}');
});

test("a field added to an expiring hash or sorted set expires with it", async (t) => {
  const { redis } = await setup(t);
  await redis.hSet("session", "user", "7");
  await redis.expire("session", 100);
  await redis.hSet("session", "seen", "1");
  await redis.hIncrBy("session", "hits", 1);
  assert.ok(await redis.ttl("session") > 90, "-1 here would mean the new field never expires");
  await redis.zAdd("rate", { score: 1, value: "a" });
  await redis.expire("rate", 100);
  await redis.zAdd("rate", { score: 2, value: "b" });
  assert.ok(await redis.ttl("rate") > 90);
});

test("fields whose expiries differ by milliseconds still share them with a new field", async (t) => {
  const { redis } = await setup(t);
  // What a clock tick between two writes leaves behind.
  await redis.hSet("session", { user: "7", seen: "1" });
  const at = Date.now() + 100_000;
  await redis.sendCommand(["PEXPIREAT", "session", String(at)]);
  await redis.hSet("session", "a", "1");
  await new Promise((resolve) => setTimeout(resolve, 5));
  for (let i = 0; i < 200; i++) await redis.hIncrBy("session", `hits${i}`, 1);
  assert.ok(await redis.ttl("session") > 90);
});

test("binary list items and set members come back as the same bytes", async (t) => {
  const { redis } = await setup(t);
  const { RESP_TYPES } = require("redis");
  const bytes = Buffer.from([0, 255, 254, 13, 10]);
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  await redis.rPush("l", bytes);
  assert.deepEqual(await binary.lPop("l"), bytes);
  await redis.sAdd("s", bytes);
  assert.equal(await redis.sIsMember("s", bytes), 1);
  assert.deepEqual([...(await binary.sMembers("s"))], [bytes]);
});

test("SCAN cursors are integers, as redis-py and go-redis require", async (t) => {
  const { redis } = await setup(t);
  for (let i = 0; i < 30; i++) await redis.set(`k${i}`, "v");
  const [cursor, first] = await redis.sendCommand(["SCAN", "0", "COUNT", "10"]);
  assert.match(cursor, /^[1-9]\d*$/);
  const [, second] = await redis.sendCommand(["SCAN", cursor, "COUNT", "10"]);
  assert.equal(new Set([...first, ...second]).size, first.length + second.length);
  await assert.rejects(redis.sendCommand(["SCAN", "999999"]), /invalid cursor/);
});

test("a pipeline of 20,000 commands is answered in order, not refused", async (t) => {
  const { redis } = await setup(t);
  const replies = await Promise.all(Array.from({ length: 20_000 }, (_, i) => redis.echo(String(i))));
  assert.ok(replies.every((reply, i) => reply === String(i)));
});

test("a server ID and API key sign a Redis client in to the same keys as the native remote client", async (t) => {
  const { db, open } = await setup(t, { server: { password: "listener-pass" } });
  db.config.upsertServer("web-1", { apiKey: "web-1-test-key" });
  const scoped = await open("web-1:web-1-test-key@");
  const main = await open("default:listener-pass@");
  await scoped.set("user:1", "from web-1");
  await main.set("user:1", "from main");
  assert.equal(await scoped.get("user:1"), "from web-1");
  assert.deepEqual(await scoped.keys("*"), ["user:1"]);
  assert.equal(await db.get("client:web-1:user:1"), "from web-1");
  await scoped.rPush("jobs", "a");
  assert.equal((await scoped.blPop("jobs", 1)).element, "a");
  // Channels are separate too.
  const listener = await open("web-1:web-1-test-key@");
  const seen = [];
  await listener.subscribe("news", (message) => seen.push(message));
  assert.equal(await main.publish("news", "main"), 0);
  assert.equal(await scoped.publish("news", "scoped"), 1);
  await eventually(() => seen.length >= 1);
  await sleep(30); // and nothing more arrives
  assert.deepEqual(seen, ["scoped"]);
  await assert.rejects(open("web-1:wrong-key-value@"), /WRONGPASS/);
  // Blocking the server in the dashboard cuts off connections already open.
  db.config.toggleServerBlocked("web-1");
  await sleep(1100);
  await assert.rejects(scoped.get("user:1"), /NOAUTH/);
});

test("without a listener password, a wrong API key is refused rather than let into the main keyspace", async (t) => {
  const { open } = await setup(t);
  await assert.rejects(open("web-1:not-a-real-key@"), /WRONGPASS/);
});

test("the listener password signs in only as default, not under a server ID's name", async (t) => {
  const { db, open } = await setup(t, { server: { password: "listener-pass" } });
  db.config.upsertServer("web-1", { apiKey: "web-1-test-key" });
  await assert.rejects(open("web-1:listener-pass@"), /WRONGPASS/);
  await assert.rejects(open("anyone:listener-pass@"), /WRONGPASS/);
  assert.equal(await (await open(":listener-pass@")).ping(), "PONG");
});

test("PING before signing in answers NOAUTH when the listener has a password", async (t) => {
  const { open } = await setup(t, { server: { password: "listener-pass" } });
  const redis = await open("default:listener-pass@");
  await redis.sendCommand(["RESET"]);
  await assert.rejects(redis.sendCommand(["PING"]), /NOAUTH/);
});

test("commands with more than a thousand arguments work, as in Redis", async (t) => {
  const { redis } = await setup(t);
  const members = Array.from({ length: 5000 }, (_, i) => `m${i}`);
  assert.equal(await redis.sAdd("big", members), 5000);
  const pairs = {};
  for (let i = 0; i < 3000; i++) pairs[`k${i}`] = String(i);
  assert.equal(await redis.mSet(pairs), "OK");
  assert.equal(await redis.get("k2999"), "2999");
  assert.equal(await redis.del(Object.keys(pairs)), 3000);
});

test("SUBSCRIBE and AUTH inside MULTI are refused and abort the transaction", async (t) => {
  const { redis } = await setup(t);
  assert.equal(await redis.sendCommand(["MULTI"]), "OK");
  await assert.rejects(redis.sendCommand(["SUBSCRIBE", "c"]), /not allowed inside a transaction/);
  assert.equal(await redis.sendCommand(["SET", "a", "1"]), "QUEUED");
  await assert.rejects(redis.sendCommand(["EXEC"]), /EXECABORT/);
  assert.equal(await redis.get("a"), null);
});
