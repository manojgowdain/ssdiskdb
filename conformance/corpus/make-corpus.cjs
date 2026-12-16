#!/usr/bin/env node
// Writes a corpus folder with the Node 0.5 engine (sdk/dist), for the Rust engine's compatibility gate:
// the Rust engine must read these folders and dump them byte for byte like dump-corpus.cjs does.
//
//   node conformance/corpus/make-corpus.cjs basic [--force]   -> conformance/corpus/v0.5-basic/
//
// "basic": strings (every JSON type), hashes, sorted sets, TTL keys, and two server namespaces.
// Values are fixed and expiries absolute (2100-01-01). A rebuild is still not byte-identical (the
// config:format:* markers hold the time they were written), so the committed folder and its .dump
// are the reference: rebuild only on purpose, and commit the folder and the new .dump together.
// Build the sdk first: cd sdk && npm run build
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const sdk = path.resolve(__dirname, "..", "..", "sdk");
const dist = path.join(sdk, "dist", "cjs", "core");
if (!fs.existsSync(path.join(dist, "index.js"))) {
  console.error("sdk/dist is missing: run `cd sdk && npm run build` first");
  process.exit(2);
}
const { connect } = require(path.join(dist, "index.js"));
const { scopedClient } = require(path.join(dist, "namespace.js"));
const { version } = require(path.join(sdk, "package.json"));

/** Absolute expiry used by every TTL key: 2100-01-01T00:00:00Z. */
const EXPIRES_AT = Date.UTC(2100, 0, 1);

/** The server IDs of the two namespaces. "::1" checks the `%3A` escaping of IDs. */
const SERVERS = ["app-a", "::1"];

/** Strings: one per JSON type, plus names that need escaping in storage. */
async function strings(db, p) {
  await db.set(`${p}str:text`, "hello");
  await db.set(`${p}str:empty`, "");
  await db.set(`${p}str:unicode`, "héllo wörld · 日本語");
  await db.set(`${p}str:int`, 42);
  await db.set(`${p}str:negative`, -7);
  await db.set(`${p}str:float`, 3.14159);
  await db.set(`${p}str:small`, 1e-7);
  await db.set(`${p}str:large`, 9007199254740991);
  await db.set(`${p}str:true`, true);
  await db.set(`${p}str:false`, false);
  await db.set(`${p}str:null`, null);
  await db.set(`${p}str:array`, [1, "two", { three: 3 }, null]);
  await db.set(`${p}str:object`, { name: "Asha", tags: ["a", "b"], nested: { n: 1, ok: true } });
  await db.set(`${p}str:quotes`, 'say "hi"\n\ttab\\slash');
  await db.set(`${p}name:with:colons`, "colons");
  await db.set(`${p}name%with%percent`, "percent");
  await db.set(`${p}name with spaces`, "spaces");
  await db.set(`${p}counter`, 0);
  await db.incrby(`${p}counter`, 5);
}

async function hashes(db, p) {
  await db.hset(`${p}user:1`, "name", "Asha");
  await db.hset(`${p}user:1`, "age", 31);
  await db.hset(`${p}user:1`, "profile", { city: "Bengaluru", langs: ["kn", "en"] });
  await db.hset(`${p}user:1`, "field:with:colons", "x");
  await db.hset(`${p}hash%percent`, "f", "percent in name");
  await db.hincrby(`${p}hits`, "home", 3);
  await db.hincrby(`${p}hits`, "about", 1);
}

async function sortedSets(db, p) {
  await db.zset(`${p}board`, "alice", 100);
  await db.zset(`${p}board`, "bob", 250.5);
  await db.zset(`${p}board`, "carol", -3);
  await db.zset(`${p}board`, "dave", 0);
  await db.zset(`${p}board`, "huge", 1e21);
  await db.zset(`${p}board`, "tiny-negative", -1e-9);
  await db.zset(`${p}z:with:colons`, "member:with:colons", 1);
}

async function ttlKeys(db, p) {
  await db.set(`${p}ttl:str`, "expires in 2100");
  await db.expireat(`${p}ttl:str`, EXPIRES_AT);
  await db.set(`${p}ttl:obj`, { session: "abc", n: 1 });
  await db.expireat(`${p}ttl:obj`, EXPIRES_AT);
  await db.hset(`${p}ttl:hash`, "f", "v");
  await db.expireat(`${p}ttl:hash`, EXPIRES_AT);
  await db.zset(`${p}ttl:zset`, "m", 1);
  await db.expireat(`${p}ttl:zset`, EXPIRES_AT);
}

const KINDS = {
  basic: async (db) => {
    for (const fill of [strings, hashes, sortedSets, ttlKeys]) await fill(db, "");
    for (const id of SERVERS) {
      const scoped = scopedClient(db, id);
      await strings(scoped, "");
      await hashes(scoped, "");
      await sortedSets(scoped, "");
      await ttlKeys(scoped, "");
    }
  },
};

async function main() {
  const kind = process.argv[2];
  const force = process.argv.includes("--force");
  if (!KINDS[kind]) {
    console.error(`usage: make-corpus.cjs <${Object.keys(KINDS).join("|")}> [--force]`);
    process.exit(2);
  }
  const out = path.join(__dirname, `v0.5-${kind}`);
  if (fs.existsSync(out)) {
    if (!force) {
      console.error(`${out} exists; pass --force to rebuild it`);
      process.exit(2);
    }
    fs.rmSync(out, { recursive: true, force: true });
  }
  const db = await connect(out);
  try {
    await KINDS[kind](db);
  } finally {
    await db.close();
  }
  // Compact, so the records sit in a snappy-compressed table (.ldb), not only in the write-ahead
  // log: the Rust engine must prove it reads snappy tables (plan risk R1).
  const { Level } = require(require.resolve("level", { paths: [sdk] }));
  const raw = new Level(out, { createIfMissing: false });
  await raw.open();
  await raw.compactRange("\x00", "\xff");
  await raw.close();
  if (!fs.readdirSync(out).some((f) => f.endsWith(".ldb"))) throw new Error("compaction wrote no .ldb table");
  // LevelDB's info logs and lock file are recreated on open; keep them out of the corpus.
  for (const f of ["LOCK", "LOG", "LOG.old"]) fs.rmSync(path.join(out, f), { force: true });
  console.log(`wrote ${path.relative(process.cwd(), out)} with ssdiskdb ${version}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
