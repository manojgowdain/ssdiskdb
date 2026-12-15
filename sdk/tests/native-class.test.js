const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const sdk = require("../dist/cjs/core/index.js");
const { tempDir } = require("./helpers.cjs");

const SSDiskDB = sdk.default;

/** A folder removed after the test, once `closeFirst` (the database) has closed. */
function folder(t, closeFirst = () => undefined) {
  const dir = tempDir("ssdiskdb-class-");
  t.after(async () => {
    await closeFirst();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return dir;
}

test("new SSDiskDB() is usable at once: every method waits for the database to open", async (t) => {
  let db;
  db = new SSDiskDB(folder(t, () => db.close()));
  await db.set("user:1", "Manoj");
  assert.equal(await db.get("user:1"), "Manoj");
  await db.zset("board", "a", 1);
  assert.deepEqual(await db.zrevrange("board", 0, -1), ["a"]);
  assert.equal((await db.atomic({ operations: [{ type: "incr", key: "n" }] })).ok, true);
  const keys = [];
  for await (const entry of db.streamScan()) keys.push(entry.key);
  assert.deepEqual(keys.sort(), ["n", "user:1"]);
  assert.equal((await db.health()).checks.storage.ok, true);
  assert.equal(SSDiskDB, sdk.SSDiskDB);
  assert.equal(SSDiskDB.connect, sdk.connect, "default.connect keeps working");
});

test("open() surfaces open errors; close() is idempotent and later calls fail clearly", async (t) => {
  const dir = folder(t);
  const first = new SSDiskDB(dir);
  await first.open();
  const second = new SSDiskDB(dir);
  await assert.rejects(second.open(), /failed to open|lock/i);
  await assert.rejects(second.get("k"), /failed to open|lock/i);
  await first.close();
  await first.close();
  await assert.rejects(first.get("k"), /closed/);
  await second.close();
});

test("the options form matches connect() and maintenance methods work", async (t) => {
  let db;
  const dir = folder(t, () => db.close());
  db = new SSDiskDB({ storagePath: dir, cache: { enabled: true, policy: "lfu" } });
  await db.set("k", 1);
  await db.get("k");
  assert.equal((await db.cacheStats()).policy, "lfu");
  const file = path.join(dir, "..", `${path.basename(dir)}.ssdbak`);
  t.after(() => fs.rmSync(file, { force: true }));
  assert.equal((await db.backup(file)).records, 1);
});
