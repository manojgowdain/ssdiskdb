const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createClient } = require("redis");
const { openDb, tempDir } = require("./helpers.cjs");
const { RespClient } = require("../dist/cjs/core/resp/client.js");
const {
  RedisSource, NativeMigrationTarget, RespMigrationTarget, migrateRedis, verifyRedisMigration, analyzeRedisCommands
} = require("../dist/cjs/core/migrate/redis.js");

const BINARY = Buffer.from([0x00, 0xff, 0x10, 0x80]);

/** An SSDiskDB RESP listener standing in for Redis, filled through node-redis. */
async function redisLikeSource(t) {
  const { db } = await openDb(t);
  const address = await db.startRespServer({ host: "127.0.0.1", port: 0 });
  const redis = createClient({ url: `redis://${address}`, RESP: 2 });
  redis.on("error", () => {});
  await redis.connect();
  t.after(() => redis.close());
  await redis.set("str", "hello");
  await redis.set("bin", BINARY);
  await redis.set("expiring", "soon", { PX: 600_000 });
  await redis.hSet("hash", { a: "1", b: "two" });
  await redis.rPush("list", ["x", "y", "x"]);
  await redis.sAdd("set", ["m1", "m2"]);
  await redis.zAdd("zset", [{ score: 1.5, value: "low" }, { score: 9, value: "high" }]);
  await redis.expire("zset", 3600);
  await db.jsonset("doc", { not: "a redis type" }); // TYPE answers "json"
  await db.xadd("events", { e: "1" }); // TYPE answers "stream"
  const client = await RespClient.connect(`redis://${address}`);
  t.after(() => client.close());
  return { db, address, source: new RedisSource(client) };
}

function nativeTarget(db) {
  return new NativeMigrationTarget((method, args) => db[method](...args), "test target");
}

test("migrates every supported type with TTLs and binary values; reports unsupported types by key", async (t) => {
  const { source } = await redisLikeSource(t);
  const { db: target } = await openDb(t);
  const progress = [];
  const report = await migrateRedis(source, nativeTarget(target), { batchSize: 3, onProgress: (p) => progress.push(p) });
  assert.equal(report.totals.scanned, 9);
  assert.equal(report.totals.migrated, 7);
  assert.deepEqual(report.byType, { string: 3, hash: 1, list: 1, set: 1, zset: 1 });
  assert.equal(report.totals.unsupported, 2);
  assert.deepEqual(report.unsupported.map((u) => `${u.key}:${u.type}`).sort(), ["doc:json", "events:stream"]);
  assert.equal(report.totals.failed, 0);
  assert.ok(progress.length >= 3, "progress reported per batch");

  assert.equal(await target.get("str"), "hello");
  assert.deepEqual(await target.get("bin"), BINARY);
  assert.ok((await target.pttl("expiring")) > 590_000);
  assert.deepEqual(await target.hgetall("hash"), { a: "1", b: "two" });
  assert.deepEqual(await target.lrange("list", 0, -1), ["x", "y", "x"]);
  assert.deepEqual((await target.smembers("set")).sort(), ["m1", "m2"]);
  assert.deepEqual(await target.zrange("zset", 0, -1, { withScores: true }), [{ member: "low", score: 1.5 }, { member: "high", score: 9 }]);
  assert.ok((await target.pttl("zset")) > 3_500_000);

  const verification = await verifyRedisMigration(source, nativeTarget(target));
  assert.equal(verification.ok, true, JSON.stringify(verification));
  assert.equal(verification.matched, 7);
  assert.equal(verification.counts.unsupported, 2);
});

test("verification finds missing keys, changed values and lost TTLs", async (t) => {
  const { source } = await redisLikeSource(t);
  const { db: target } = await openDb(t);
  await migrateRedis(source, nativeTarget(target));
  await target.del("list");
  await target.hset("hash", "b", "changed");
  await target.persist("expiring");
  await target.zset("zset", "high", 10);
  const report = await verifyRedisMigration(source, nativeTarget(target));
  assert.equal(report.ok, false);
  assert.deepEqual(report.missing, ["list"]);
  assert.deepEqual(report.valueMismatch.map((m) => m.key).sort(), ["hash", "zset"]);
  assert.deepEqual(report.ttlMismatch.map((m) => m.key), ["expiring"]);
});

test("conflict policies, dry run and migration into a RESP target", async (t) => {
  const { source } = await redisLikeSource(t);
  const { db: target } = await openDb(t);
  await target.set("str", "already here");

  const dry = await migrateRedis(source, nativeTarget(target), { dryRun: true });
  assert.equal(dry.totals.migrated, 6);
  assert.equal(dry.totals.skippedExisting, 1);
  assert.equal(await target.get("hash"), undefined, "a dry run writes nothing");
  assert.equal(await target.hlen("hash"), 0);

  const skip = await migrateRedis(source, nativeTarget(target));
  assert.deepEqual(skip.skippedExisting, ["str"]);
  assert.equal(await target.get("str"), "already here");

  const overwrite = await migrateRedis(source, nativeTarget(target), { onConflict: "overwrite" });
  assert.equal(overwrite.totals.migrated, 7);
  assert.equal(await target.get("str"), "hello");
  assert.deepEqual(await target.lrange("list", 0, -1), ["x", "y", "x"], "overwrite replaces, it does not append");

  const fail = await migrateRedis(source, nativeTarget(target), { onConflict: "fail" });
  assert.equal(fail.aborted, true);

  const { db: respTargetDb } = await openDb(t);
  const respAddress = await respTargetDb.startRespServer({ host: "127.0.0.1", port: 0 });
  const respTarget = new RespMigrationTarget(await RespClient.connect(`redis://${respAddress}`));
  t.after(() => respTarget.close());
  const viaResp = await migrateRedis(source, respTarget);
  assert.equal(viaResp.totals.migrated, 7);
  assert.deepEqual(await respTargetDb.get("bin"), BINARY);
  assert.equal((await verifyRedisMigration(source, respTarget)).ok, true);
});

/** A scripted server that speaks just enough Redis for edge cases SSDiskDB cannot produce. */
async function fakeRedis(t, handlers) {
  const calls = [];
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const parsed = parse(buffer);
        if (!parsed) break;
        buffer = buffer.subarray(parsed.length);
        const [name, ...args] = parsed.args;
        calls.push([name.toString().toUpperCase(), ...args]);
        socket.write(handlers(name.toString().toUpperCase(), args) ?? "-ERR unknown command\r\n");
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { url: `redis://127.0.0.1:${server.address().port}`, calls };
}

function parse(buffer) {
  if (buffer[0] !== 42) return undefined;
  let offset = buffer.indexOf("\r\n");
  if (offset < 0) return undefined;
  const count = Number(buffer.subarray(1, offset).toString());
  offset += 2;
  const args = [];
  for (let i = 0; i < count; i++) {
    const end = buffer.indexOf("\r\n", offset);
    if (end < 0) return undefined;
    const length = Number(buffer.subarray(offset + 1, end).toString());
    if (buffer.length < end + 2 + length + 2) return undefined;
    args.push(buffer.subarray(end + 2, end + 2 + length));
    offset = end + 2 + length + 2;
  }
  return { args, length: offset };
}

const bulk = (value) => {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return Buffer.concat([Buffer.from(`$${bytes.length}\r\n`), bytes, Buffer.from("\r\n")]);
};
const arr = (items) => Buffer.concat([Buffer.from(`*${items.length}\r\n`), ...items]);

test("edge cases from real Redis: infinite scores, binary keys, transient errors, command analysis", async (t) => {
  const binaryKey = Buffer.from([0xc3, 0x28]);
  let flaky = 1;
  const { url } = await fakeRedis(t, (name, args) => {
    if (name === "SCAN") return arr([bulk("0"), arr([bulk("inf-z"), bulk(binaryKey), bulk("flaky")])]);
    if (name === "TYPE") return `+${args[0].equals(binaryKey) || args[0].toString() === "flaky" ? "string" : "zset"}\r\n`;
    if (name === "PTTL") return ":-1\r\n";
    if (name === "ZRANGE") return arr([bulk("a"), bulk("inf")]);
    if (name === "GET") return flaky-- > 0 ? "-LOADING Redis is loading the dataset in memory\r\n" : bulk("recovered");
    if (name === "INFO") return bulk("# Commandstats\r\ncmdstat_get:calls=10,usec=1\r\ncmdstat_xgroup|create:calls=2,usec=1\r\ncmdstat_client|setinfo:calls=4,usec=1\r\n");
    return undefined;
  });
  const source = new RedisSource(await RespClient.connect(url));
  t.after(() => source.client.close());
  const { db: target } = await openDb(t);
  const report = await migrateRedis(source, nativeTarget(target), { retries: 2 });
  assert.equal(report.totals.migrated, 1, JSON.stringify(report));
  assert.equal(await target.get("flaky"), "recovered", "a transient error is retried");
  assert.equal(report.totals.failed, 2);
  const errors = Object.fromEntries(report.failed.map((f) => [f.key, f.error]));
  assert.match(errors["inf-z"], /not finite/);
  assert.match(errors[`base64:${binaryKey.toString("base64")}`], /binary/);

  const commands = await analyzeRedisCommands(source);
  assert.deepEqual(commands.unsupported.map((c) => c.command), ["XGROUP"]);
  assert.deepEqual(commands.commands.find((c) => c.command === "CLIENT"), { command: "CLIENT", calls: 4, supported: true });
});

test("ssdiskdb migrate redis --verify --report works end to end from the CLI", async (t) => {
  const { address } = await redisLikeSource(t);
  const storagePath = tempDir("ssdiskdb-migrate-cli-");
  const reportFile = path.join(storagePath, "..", `${path.basename(storagePath)}-report.json`);
  t.after(() => {
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(reportFile, { force: true });
  });
  const cli = path.resolve(__dirname, "../dist/cjs/cli/index.js");
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  const result = await run(["migrate", "redis", "--source", `redis://${address}`, "--path", storagePath, "--verify", "--report", reportFile]);
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /migrated 7/);
  assert.match(result.stdout, /unsupported: doc \(json\)/);
  assert.match(result.stdout, /Verification: OK/);
  const saved = JSON.parse(fs.readFileSync(reportFile, "utf8"));
  assert.equal(saved.migration.totals.migrated, 7);
  assert.equal(saved.verification.ok, true);

  const commands = await run(["migrate", "commands", "--source", `redis://${address}`]);
  assert.equal(commands.status, 1, "SSDiskDB's INFO has no commandstats section: reported as an error, not a crash");
  assert.match(commands.stderr, /no INFO commandstats/);
});
