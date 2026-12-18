const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openDb, tempDir } = require("./helpers.cjs");
const { verifyBackup, listBackups, pruneBackups } = require("../dist/cjs/core/backup.js");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function scratch(t) {
  const dir = tempDir("ssdiskdb-backup-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function fill(db) {
  await db.set("s", "string");
  await db.set("buf", Buffer.from([0, 1, 2, 255]));
  await db.set("ttl", "keeps", { ttl: 60_000 });
  await db.hmset("h", { a: 1, "b:c": { nested: true } });
  await db.zset("z", "low", 1);
  await db.zset("z", "high", 9);
  await db.rpush("l", ["x", "y"]);
  await db.sadd("st", ["m"]);
  await db.jsonset("j", { deep: { n: 1 } });
  await db.xadd("x", { e: 1 });
}

async function snapshot(db) {
  return {
    s: await db.get("s"),
    buf: await db.get("buf"),
    ttl: await db.get("ttl"),
    ttlLive: (await db.pttl("ttl")) > 0,
    h: await db.hgetall("h"),
    z: await db.zrange("z", 0, -1, { withScores: true }),
    l: await db.lrange("l", 0, -1),
    st: await db.smembers("st"),
    j: await db.jsonget("j"),
    x: (await db.xrange("x")).length
  };
}

test("backup and replace-restore round-trip every data type, TTLs and indexes", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await fill(db);
  const expected = await snapshot(db);
  const result = await db.backup(path.join(dir, "full.ssdbak"));
  assert.equal(result.compressed, true);
  assert.equal(result.encrypted, false);
  assert.equal(result.records, 11); // 2 hash fields and 2 members are one record each
  assert.equal((await verifyBackup(result.path)).ok, true);

  await db.set("s", "changed");
  await db.set("extra", 1);
  await db.zset("z", "low", 100);
  const restored = await db.restore(result.path);
  assert.equal(restored.restored, 11);
  assert.deepEqual(await snapshot(db), expected);
  assert.equal(await db.get("extra"), undefined, "replace mode removes keys not in the backup");
  assert.equal((await db.checkIntegrity()).ok, true);
});

test("merge restore keeps keys that are not in the backup", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await db.set("a", 1);
  const { path: file } = await db.backup(path.join(dir, "m.ssdbak"), { compress: false });
  await db.set("a", 2);
  await db.set("b", 3);
  await db.restore(file, { mode: "merge" });
  assert.equal(await db.get("a"), 1);
  assert.equal(await db.get("b"), 3);
});

test("encrypted backups need the right passphrase; tampering is detected before any data changes", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await fill(db);
  const file = path.join(dir, "enc.ssdbak");
  const result = await db.backup(file, { passphrase: "correct horse battery" });
  assert.equal(result.encrypted, true);
  assert.equal(fs.readFileSync(file).includes(Buffer.from("string")), false, "plaintext must not appear");

  const withoutKey = await verifyBackup(file);
  assert.equal(withoutKey.ok, true);
  assert.equal(withoutKey.contentVerified, false);
  assert.equal((await verifyBackup(file, { passphrase: "correct horse battery" })).contentVerified, true);
  const wrong = await verifyBackup(file, { passphrase: "wrong" });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /wrong passphrase|decrypted/);
  await assert.rejects(db.restore(file), /passphrase is required/);

  await db.set("s", "untouched");
  await assert.rejects(db.restore(file, { passphrase: "wrong" }), /verification failed/);
  assert.equal(await db.get("s"), "untouched");

  const bytes = fs.readFileSync(file);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  const tampered = path.join(dir, "tampered.ssdbak");
  fs.writeFileSync(tampered, bytes);
  const report = await verifyBackup(tampered, { passphrase: "correct horse battery" });
  assert.equal(report.ok, false);
  await assert.rejects(db.restore(tampered, { passphrase: "correct horse battery" }), /verification failed/);
  assert.equal(await db.get("s"), "untouched");

  fs.writeFileSync(path.join(dir, "truncated.ssdbak"), bytes.subarray(0, bytes.length - 5));
  assert.match((await verifyBackup(path.join(dir, "truncated.ssdbak"))).error, /truncated/);

  await db.restore(file, { passphrase: "correct horse battery" });
  assert.equal(await db.get("s"), "string");
});

test("a backup is one point in time while writes continue", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await db.mset(Array.from({ length: 3000 }, (_, i) => [`k${String(i).padStart(5, "0")}`, i]));
  let writing = true;
  const writer = (async () => {
    let n = 0;
    while (writing) await db.set(`late${n++}`, n);
  })();
  const result = await db.backup(path.join(dir, "live.ssdbak"));
  writing = false;
  await writer;
  // Every key present at the start is in the backup; nothing torn.
  const { db: target } = await openDb(t);
  await target.restore(result.path);
  assert.equal(await target.get("k02999"), 2999);
  assert.equal((await target.keys("k*")).length, 3000);
  assert.equal((await verifyBackup(result.path)).records, result.records);
});

test("expired records are left out of backups and restores", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await db.set("short", 1, { ttl: 30 });
  await db.set("keep", 1);
  await sleep(60);
  const result = await db.backup(path.join(dir, "exp.ssdbak"));
  assert.equal(result.records, 1);
});

test("writes are rejected while a restore runs", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await db.mset(Array.from({ length: 5000 }, (_, i) => [`k${i}`, "x".repeat(100)]));
  const { path: file } = await db.backup(path.join(dir, "busy.ssdbak"));
  const restoring = db.restore(file);
  // The file is fully verified first; writes are refused once data starts changing.
  while (!db.readOnly) await sleep(1);
  await assert.rejects(db.set("during", 1), /READONLY/);
  await restoring;
  assert.equal(db.readOnly, false);
  await db.set("after", 1);
  assert.equal(await db.get("after"), 1);
});

test("export and import use readable JSON Lines and validate every line first", async (t) => {
  const dir = scratch(t);
  const { db } = await openDb(t);
  await fill(db);
  const expected = await snapshot(db);
  const file = path.join(dir, "data.jsonl");
  const exported = await db.exportData(file);
  assert.equal(exported.records, 11);
  const lines = fs.readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.ok(lines.some((line) => line.type === "hash" && line.key === "h" && line.field === "b:c"));
  assert.ok(lines.some((line) => line.type === "zset" && line.field === "high" && line.value === 9));

  const { db: target } = await openDb(t);
  await target.set("existing", 1);
  const imported = await target.importData(file);
  assert.equal(imported.imported, 11);
  assert.deepEqual(await snapshot(target), expected);
  assert.equal(await target.get("existing"), 1);

  const bad = path.join(dir, "bad.jsonl");
  fs.writeFileSync(bad, `${JSON.stringify({ type: "string", key: "ok", value: 1 })}\n{"type":"zset","key":"z","field":"m","value":"NaN"}\n`);
  await assert.rejects(target.importData(bad), /Line 2/);
  assert.equal(await target.get("ok"), undefined, "nothing is imported when a line is invalid");
});

test("scheduled backups run on an interval and apply the retention policy", async (t) => {
  const dir = tempDir("ssdiskdb-backup-");
  const { db } = await openDb(t, { backup: { directory: dir, intervalMs: 1000, retain: { count: 2 } } });
  // Let openDb's cleanup stop the scheduler before removing its output directory.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await db.set("k", 1);
  for (let i = 0; i < 3; i++) {
    await db.backupNow();
    await sleep(5);
  }
  const backups = await listBackups(dir);
  assert.equal(backups.length, 2);
  assert.ok(db.backupStatus().lastBackup);
  assert.deepEqual(await pruneBackups(dir, { count: 1 }), [backups[1].path]);
  const { BackupScheduler } = require("../dist/cjs/core/backup.js");
  assert.throws(() => new BackupScheduler({}, { directory: dir, intervalMs: 5 }), /intervalMs/);
});
