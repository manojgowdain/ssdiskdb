const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Level } = require("level");
const { connect, openDb, tempDir } = require("./helpers.cjs");
const { DATA_OPERATIONS } = require("../dist/cjs/core/operation-catalog.js");
const { scopedClient } = require("../dist/cjs/core/namespace.js");
const { RecordCache } = require("../dist/cjs/core/cache.js");
const { LatencyHistogram } = require("../dist/cjs/core/metrics.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("read-only mode rejects every write, still serves reads, and can be lifted", async (t) => {
  const { db } = await openDb(t);
  await db.set("k", 1);
  await db.setReadOnly(true, "maintenance window");
  assert.equal(db.readOnly, true);
  await assert.rejects(db.set("k", 2), /READONLY Write rejected: maintenance window/);
  await assert.rejects(db.hset("h", "f", 1), /READONLY/);
  await assert.rejects(db.atomic({ operations: [{ type: "set", key: "k", value: 3 }] }), /READONLY/);
  await assert.rejects(db.flush(), /READONLY/);
  assert.equal(await db.get("k"), 1);
  assert.equal((await db.health()).checks.writable.ok, false);
  await db.setReadOnly(false);
  await db.set("k", 2);
  assert.equal(await db.get("k"), 2);
});

test("a database opened read-only refuses writes and restores", async (t) => {
  const { db } = await openDb(t, { storage: { readOnly: true } });
  await assert.rejects(db.set("k", 1), /opened read-only/);
  assert.equal((await db.stats()).errors, 1);
});

test("health and info report storage, disk, cache and LevelDB state", async (t) => {
  const { db, storagePath } = await openDb(t, { cache: { enabled: true, maxEntries: 10 } });
  await db.set("a", 1);
  await db.get("a");
  const health = await db.health();
  assert.equal(health.checks.storage.ok, true);
  assert.equal(health.checks.ttl.ok, true);
  assert.notEqual(health.status, "error");
  const info = await db.info({ countKeys: true });
  assert.equal(info.storagePath, storagePath);
  assert.equal(info.durability, "async");
  assert.equal(info.keys, 1);
  assert.ok(info.disk.usageBytes > 0);
  assert.equal(info.cache.entries, 1);
  assert.ok(Array.isArray(info.leveldb.filesPerLevel));
  assert.equal(typeof info.leveldb.compactionStats, "string");
  await db.compact();
});

test("checkIntegrity finds and repairs missing and orphaned index rows", async (t) => {
  const storagePath = tempDir();
  let db = await connect({ storagePath });
  await db.set("ttl", 1, { ttl: 600_000 });
  await db.zset("z", "a", 1);
  await db.zset("z", "b", 2);
  await db.close();
  const raw = new Level(storagePath);
  await raw.open();
  for await (const key of raw.keys({ gte: "ttl/", lt: "ttl0" })) await raw.del(key);
  const index = [];
  for await (const key of raw.keys({ gte: "zs:", lt: "zs;" })) index.push(key);
  await raw.del(index[0]);
  await raw.put("zs:z:8000000000000000:ghost", "\u0000");
  await raw.put("s:broken", Buffer.from([1, 2]), { valueEncoding: "buffer" });
  await raw.close();

  db = await connect({ storagePath });
  t.after(async () => {
    await db.close();
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const found = await db.checkIntegrity();
  assert.equal(found.ok, false);
  assert.equal(found.missingTtlRows, 1);
  assert.equal(found.missingIndexRows, 1);
  assert.equal(found.orphanIndexRows, 1);
  assert.equal(found.corruptCount, 1);
  assert.deepEqual(found.corrupt, ["s:broken"]);

  await db.del("broken");
  const repaired = await db.checkIntegrity({ repair: true });
  assert.equal(repaired.repaired, 3);
  assert.equal(repaired.ok, true, JSON.stringify(repaired));
  assert.deepEqual(await db.zrange("z", 0, -1), ["a", "b"]);
  assert.equal((await db.checkIntegrity()).ok, true);
});

test("sync durability passes fsync through every write path", async (t) => {
  const { db } = await openDb(t, { storage: { durability: "sync" } });
  await db.set("a", 1, { ttl: 60_000 });
  await db.mset([["b", 2]]);
  await db.zset("z", "m", 1);
  await db.atomic({ operations: [{ type: "incr", key: "a" }] });
  assert.equal((await db.info()).durability, "sync");
  assert.equal(await db.get("a"), 2);
  await assert.rejects(connect({ storagePath: tempDir(), storage: { durability: "fast" } }), /durability/);
});

test("stats report per-operation latency percentiles and errors; Prometheus text is valid", async (t) => {
  const { db } = await openDb(t);
  for (let i = 0; i < 50; i++) await db.set(`k${i}`, i);
  for (let i = 0; i < 50; i++) await db.get(`k${i}`);
  await db.hexists("h", "f"); // hexists -> internal calls are not counted twice
  await assert.rejects(db.incr("k-text-missing", 1.5));
  const stats = await db.stats();
  assert.equal(stats.operations.set.count, 50);
  assert.equal(stats.operations.get.count, 50);
  assert.equal(stats.operations.hexists.count, 1);
  assert.equal(stats.operations.hget, undefined);
  assert.equal(stats.operations.incr.errors, 1);
  assert.equal(stats.errors, 1);
  assert.ok(stats.readLatency.p50Ms > 0 && stats.readLatency.p50Ms <= stats.readLatency.p99Ms);
  assert.ok(stats.writeLatency.count >= 51);
  const text = await db.metricsText();
  assert.match(text, /^# TYPE ssdiskdb_operation_duration_seconds histogram$/m);
  assert.match(text, /^ssdiskdb_operation_duration_seconds_count\{operation="set"\} 50$/m);
  assert.match(text, /^ssdiskdb_disk_usage_bytes \d+$/m);
  for (const line of text.trim().split("\n")) assert.match(line, /^(# (HELP|TYPE) \S+ .+|[a-z_]+(\{[^}]*\})? -?[\d.e+-]+)$/, line);
});

test("latency histogram percentiles are within bucket resolution", () => {
  const histogram = new LatencyHistogram();
  for (let i = 1; i <= 1000; i++) histogram.record(i / 10); // 0.1 .. 100 ms
  const p50 = histogram.percentile(0.5);
  const p99 = histogram.percentile(0.99);
  assert.ok(p50 >= 50 && p50 <= 50 * 1.2, String(p50));
  assert.ok(p99 >= 99 && p99 <= 100, String(p99));
});

test("cache: LFU keeps frequently used keys; byte bound, admission and negative entries", () => {
  const lfu = new RecordCache({ policy: "lfu", maxEntries: 2 });
  lfu.set("hot", { value: Buffer.from("1") });
  lfu.set("cold", { value: Buffer.from("2") });
  lfu.get("hot"); lfu.get("hot");
  lfu.set("new", { value: Buffer.from("3") });
  assert.ok(lfu.get("hot"));
  assert.equal(lfu.get("cold"), undefined);
  assert.equal(lfu.stats().evictions, 1);

  const bytes = new RecordCache({ maxBytes: 1000 });
  for (let i = 0; i < 10; i++) bytes.set(`k${i}`, { value: Buffer.alloc(300) });
  assert.ok(bytes.stats().bytes <= 1000);
  assert.ok(bytes.size >= 1 && bytes.size < 10);
  assert.equal(bytes.set("huge", { value: Buffer.alloc(5000) }), false);

  const admission = new RecordCache({ admission: "second-hit" });
  assert.equal(admission.set("k", { value: Buffer.from("x") }), false);
  assert.equal(admission.set("k", { value: Buffer.from("x") }), true);

  const negative = new RecordCache({ negativeTtl: 1000 });
  negative.setNegative("missing");
  assert.equal(negative.get("missing").negative, true);
  assert.throws(() => new RecordCache({ policy: "random" }), /policy/);
});

test("cached reads stay consistent with writes, deletes, expiry and negative entries", async (t) => {
  const { db } = await openDb(t, { cache: { enabled: true, maxEntries: 100, negativeTtl: 60_000 } });
  assert.equal(await db.get("k"), undefined); // negative entry
  await db.set("k", 1);
  assert.equal(await db.get("k"), 1);
  await db.atomic({ operations: [{ type: "set", key: "k", value: 2 }] });
  assert.equal(await db.get("k"), 2);
  await db.mset([["k", 3]]);
  assert.equal(await db.get("k"), 3);
  await db.rename("k", "k2");
  assert.equal(await db.get("k"), undefined);
  assert.equal(await db.get("k2"), 3);
  assert.equal(await db.get("k2"), 3); // second read is a cache hit
  await db.set("short", 1, { ttl: 30 });
  assert.equal(await db.get("short"), 1);
  await sleep(60);
  assert.equal(await db.get("short"), undefined);
  assert.ok((await db.stats()).cacheHits > 0);
});

test("concurrent misses on one key read storage once (stampede protection)", async (t) => {
  const { db } = await openDb(t, { cache: { enabled: true } });
  await db.set("popular", "v");
  await db.cacheInvalidate();
  const before = (await db.stats()).reads;
  const values = await Promise.all(Array.from({ length: 100 }, () => db.get("popular")));
  assert.ok(values.every((value) => value === "v"));
  assert.equal((await db.stats()).reads - before, 1);
});

test("cache warm-up preloads a prefix and invalidation drops it", async (t) => {
  const { db } = await openDb(t, { cache: { enabled: true, admission: "second-hit" } });
  await db.mset([["user:1", 1], ["user:2", 2], ["other", 3]]);
  assert.equal(await db.cacheWarm("user:"), 2);
  const hits = (await db.stats()).cacheHits;
  await db.get("user:1");
  assert.equal((await db.stats()).cacheHits, hits + 1);
  assert.equal(await db.cacheInvalidate("user:"), 2);
  assert.equal((await db.cacheStats()).entries, 0);
});

test("hmset is atomic and hash helpers skip expired fields", async (t) => {
  const { db } = await openDb(t);
  assert.equal(await db.hmset("h", { a: 1, b: 2, c: 3 }), 3);
  await db.hset("h", "gone", 1, { ttl: 20 });
  await sleep(40);
  assert.deepEqual(await db.hmget("h", ["a", "gone", "zz"]), [1, undefined, undefined]);
  assert.deepEqual((await db.hkeys("h")).sort(), ["a", "b", "c"]);
  assert.equal(await db.hlen("h"), 3);
  assert.equal(await db.hexists("h", "gone"), false);
  await assert.rejects(db.hmset("h", null), /object/);
});

test("every catalog operation is mapped for namespaced clients (fail closed otherwise)", async (t) => {
  const { db } = await openDb(t);
  const scoped = scopedClient(db, "edge");
  for (const operation of DATA_OPERATIONS) {
    const fn = scoped[operation.name];
    assert.equal(typeof fn, "function", operation.name);
    assert.doesNotMatch(String(fn), /not available to namespaced clients/, `${operation.name} has no namespace mapping`);
  }
});

test("maintenance operations are not reachable through the data catalog", () => {
  const names = new Set(DATA_OPERATIONS.map((operation) => operation.name));
  for (const name of ["backup", "restore", "importData", "exportData", "setReadOnly", "checkIntegrity", "compact", "info", "cacheWarm"]) {
    assert.equal(names.has(name), false, name);
  }
});

test("after a hard kill mid-write, every atomic batch is all-or-nothing and indexes agree", async (t) => {
  const storagePath = tempDir();
  let db;
  t.after(async () => {
    await db?.close();
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const script = `
    const { connect } = require(${JSON.stringify(path.resolve(__dirname, "../dist/cjs/core/index.js"))});
    (async () => {
      const db = await connect({ storagePath: ${JSON.stringify(storagePath)} });
      process.send("ready");
      for (let i = 0; ; i++) {
        await db.atomic({ operations: [
          { type: "set", key: "a" + i, value: i, ttl: 3600000 },
          { type: "set", key: "b" + i, value: i }
        ] });
        await db.zset("z", "m" + (i % 50), i);
      }
    })();
  `;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  await new Promise((resolve) => child.once("message", resolve));
  await sleep(400);
  child.kill("SIGKILL");
  await new Promise((resolve) => child.once("exit", resolve));

  db = await connect({ storagePath });
  const aKeys = await db.keys("a*");
  const bKeys = await db.keys("b*");
  assert.ok(aKeys.length > 0, "the child wrote something");
  assert.deepEqual(aKeys.map((key) => key.slice(1)).sort(), bKeys.map((key) => key.slice(1)).sort());
  const report = await db.checkIntegrity();
  assert.equal(report.corruptCount, 0);
  assert.equal(report.missingIndexRows + report.orphanIndexRows + report.missingTtlRows, 0, JSON.stringify(report));
  assert.ok((await db.zcard("z")) <= 50);
});
