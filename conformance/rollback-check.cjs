#!/usr/bin/env node
// Node half of the rollback gate (conformance/rollback-gate.sh): a 0.5 folder that the Rust
// engine has written must still be a valid 0.5 folder.
//
//   node conformance/rollback-check.cjs <folder> <count> <corpus.dump>
//
// 1. Raw check (no engine, on a copy): every record of <corpus.dump> is still there with the
//    same bytes, and the only other records are the <count> s:rollback:NNNN keys Rust wrote,
//    in 0.5's record format.
// 2. Engine check: Node 0.5 (legacy/node-0.x/dist) opens the folder itself, reads the Rust-written keys
//    and some of the original values, and closes it.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const [folder, countArg, corpusDump] = process.argv.slice(2);
if (!folder || !countArg || !corpusDump) {
  console.error("usage: rollback-check.cjs <folder> <count> <corpus.dump>");
  process.exit(2);
}
const count = Number(countArg);
const root = path.resolve(__dirname, "..");
const key = (i) => `s:rollback:${String(i).padStart(4, "0")}`;
const value = (i) => `value-${i}`;

function fail(msg) {
  console.error(`rollback-check: FAIL: ${msg}`);
  process.exit(1);
}

// 1. Raw records, through the same dump the corpus gate uses.
const dump = execFileSync(process.execPath, [path.join(__dirname, "corpus", "dump-corpus.cjs"), folder], {
  encoding: "utf8",
  maxBuffer: 64 << 20,
});
const lines = new Set(dump.split("\n").filter(Boolean));
const original = fs.readFileSync(corpusDump, "utf8").split("\n").filter(Boolean);
for (const line of original) if (!lines.has(line)) fail(`original record changed or missing: ${line.slice(0, 80)}`);
const added = [...lines].filter((l) => !original.includes(l));
if (added.length !== count) fail(`expected ${count} new records, found ${added.length}`);
for (let i = 0; i < count; i++) {
  const want = `${Buffer.from(key(i)).toString("hex")}\t${Buffer.concat([Buffer.from([0, 0]), Buffer.from(JSON.stringify(value(i)))]).toString("hex")}`;
  if (!lines.has(want)) fail(`record ${key(i)} missing or not in 0.5 format`);
}
console.log(`rollback-check: ${original.length} original records unchanged, ${count} Rust records in 0.5 format`);

// 2. Node 0.5 opens the folder Rust wrote.
const { connect } = require(path.join(root, "legacy", "node-0.x", "dist", "cjs", "core", "index.js"));
(async () => {
  const db = await connect(folder);
  try {
    for (const i of [0, 1, Math.floor(count / 2), count - 1]) {
      const got = await db.get(`rollback:${String(i).padStart(4, "0")}`);
      if (got !== value(i)) fail(`Node 0.5 read ${JSON.stringify(got)} for ${key(i)}`);
    }
    const keys = await db.keys("rollback:*");
    if (keys.length !== count) fail(`Node 0.5 lists ${keys.length} rollback keys, expected ${count}`);
    const user = await db.hgetall("user:1");
    if (user.name !== "Asha") fail(`original hash user:1 reads ${JSON.stringify(user)}`);
    if ((await db.get("legacy:object"))?.name !== "old") fail("legacy raw-JSON record no longer reads");
    if ((await db.zrange("board", 0, -1)).length !== 6) fail("sorted set board changed");
  } finally {
    await db.close();
  }
  console.log("rollback-check: Node 0.5 opened the folder and read the Rust-written keys");
})().catch((e) => fail(e.stack || e.message));
