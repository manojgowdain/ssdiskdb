/**
 * Benchmarks for the 0.5 storage features: sorted-set ranges on the score
 * index, atomic batches, the cache, and backup/restore throughput.
 *
 *   node benchmark/phase1.cjs [path-to-dist-cjs-core-index.js]
 *
 * Passing another build's index.js runs the API-compatible series against
 * it (used to compare with the previous release). Single-run numbers, not
 * guarantees.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const target = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, "../dist/cjs/core/index.js");
const { connect } = require(target);
const percentile = (samples, p) => samples.slice().sort((a, b) => a - b)[Math.min(samples.length - 1, Math.floor(samples.length * p))];

async function measure(name, operations, operation) {
  const samples = [];
  const start = process.hrtime.bigint();
  for (let i = 0; i < operations; i++) {
    const t0 = process.hrtime.bigint();
    await operation(i);
    samples.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  const seconds = Number(process.hrtime.bigint() - start) / 1e9;
  const row = { name, operations, opsPerSecond: Math.round(operations / seconds), p50Ms: +percentile(samples, 0.5).toFixed(4), p99Ms: +percentile(samples, 0.99).toFixed(4) };
  console.log(JSON.stringify(row));
  return row;
}

async function main() {
  const storagePath = fs.mkdtempSync(path.join(os.tmpdir(), "ssdiskdb-phase1-"));
  const db = await connect({ storagePath, cache: { enabled: false } });
  try {
    for (let i = 0; i < 500; i++) await db.set(`warm:${i}`, i);
    await measure("set", 3000, (i) => db.set(`k:${i}`, { i }));
    await measure("get", 3000, (i) => db.get(`k:${i}`));
    await measure("hset", 3000, (i) => db.hset("h", `f${i}`, i));
    await measure("hmget-10", 300, (i) => db.hmget("h", Array.from({ length: 10 }, (_, j) => `f${(i * 10 + j) % 3000}`)));

    const SET_SIZE = Number(process.env.ZSET_SIZE || 20000);
    for (let i = 0; i < SET_SIZE; i += 1000) {
      await Promise.all(Array.from({ length: 1000 }, (_, j) => db.zset("board", `member${i + j}`, (i + j) * 7 % SET_SIZE)));
    }
    await measure(`zrange-top10 (set of ${SET_SIZE})`, 200, () => db.zrange("board", 0, 9));
    await measure(`zrank (set of ${SET_SIZE})`, 200, (i) => db.zrank("board", `member${i * 37 % 1000}`));
    await measure(`zcard (set of ${SET_SIZE})`, 50, () => db.zcard("board"));
    if (typeof db.zrevrange === "function") {
      await measure(`zrevrange-top10 (set of ${SET_SIZE})`, 200, () => db.zrevrange("board", 0, 9));
      await measure(`zrangebyscore-100 (set of ${SET_SIZE})`, 200, (i) => db.zrangebyscore("board", i * 50, "+inf", { count: 100 }));
      await measure("zincrby", 2000, (i) => db.zincrby("board", `member${i}`, 1));
    }

    if (typeof db.atomic === "function") {
      await db.set("stock", 1_000_000);
      await measure("atomic check+3 writes", 2000, (i) => db.atomic({
        checks: [{ key: "stock", exists: true }],
        operations: [{ type: "incr", key: "stock", by: -1 }, { type: "set", key: `order:${i}`, value: i }, { type: "hset", key: "orders", field: String(i), value: 1 }]
      }));
      await measure("cas", 2000, (i) => db.cas(`cas:${i % 100}`, undefined, i));

      const backupFile = path.join(storagePath, "..", `phase1-${process.pid}.ssdbak`);
      let started = process.hrtime.bigint();
      const backup = await db.backup(backupFile, { passphrase: "benchmark passphrase" });
      const backupSeconds = Number(process.hrtime.bigint() - started) / 1e9;
      started = process.hrtime.bigint();
      await db.restore(backupFile, { passphrase: "benchmark passphrase" });
      const restoreSeconds = Number(process.hrtime.bigint() - started) / 1e9;
      console.log(JSON.stringify({ name: "backup gzip+aes (records/s)", records: backup.records, bytes: backup.bytes, opsPerSecond: Math.round(backup.records / backupSeconds) }));
      console.log(JSON.stringify({ name: "restore replace (records/s)", records: backup.records, opsPerSecond: Math.round(backup.records / restoreSeconds) }));
      fs.rmSync(backupFile, { force: true });
    }
  } finally {
    await db.close();
    fs.rmSync(storagePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  const cached = await connect({ storagePath: fs.mkdtempSync(path.join(os.tmpdir(), "ssdiskdb-phase1-cache-")), cache: { enabled: true, maxEntries: 10_000 } });
  try {
    for (let i = 0; i < 1000; i++) await cached.set(`c:${i}`, { i });
    for (let i = 0; i < 1000; i++) await cached.get(`c:${i}`);
    await measure("get (cache hit)", 5000, (i) => cached.get(`c:${i % 1000}`));
  } finally {
    await cached.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
