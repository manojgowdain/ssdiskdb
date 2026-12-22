#!/usr/bin/env node
// Writes a corpus folder with the Node 0.5 engine (legacy/node-0.x/dist), for the Rust engine's compatibility gate:
// the Rust engine must read these folders and dump them byte for byte like dump-corpus.cjs does.
//
//   node conformance/corpus/make-corpus.cjs basic [--force]   -> conformance/corpus/v0.5-basic/
//   node conformance/corpus/make-corpus.cjs full [--force]    -> conformance/corpus/v0.5-full/
//
// "basic": strings (every JSON type), hashes, sorted sets, TTL keys, and two server namespaces.
// "full": basic plus lists, sets, streams, JSON, geo, HyperLogLog, rate limits, names above U+FFFF,
//         binary values, and legacy raw-JSON records written with `level` directly.
// Values are fixed and expiries absolute (2100-01-01). A rebuild is still not byte-identical (the
// config:format:* markers hold the time they were written), so the committed folder and its .dump
// are the reference: rebuild only on purpose, and commit the folder and the new .dump together.
// Build the sdk first: cd legacy/node-0.x && npm run build
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const sdk = path.resolve(__dirname, "..", "..", "legacy", "node-0.x");
const dist = path.join(sdk, "dist", "cjs", "core");
if (!fs.existsSync(path.join(dist, "index.js"))) {
  console.error("legacy/node-0.x/dist is missing: run `cd legacy/node-0.x && npm run build` first");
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

async function lists(db, p) {
  await db.rpush(`${p}queue`, ["a", "b", { c: 3 }, 4]);
  await db.lpush(`${p}queue`, ["first"]);
  await db.rpush(`${p}list:with:colons`, ["x"]);
}

async function sets(db, p) {
  await db.sadd(`${p}tags`, ["red", "green", "blue", 7]);
  await db.sadd(`${p}set:with:colons`, ["member:with:colons"]);
}

async function streams(db, p) {
  // Explicit IDs: auto IDs hold the write time.
  await db.xadd(`${p}events`, { type: "signup", user: "asha" }, "1700000000000-0");
  await db.xadd(`${p}events`, { type: "login", n: 2 }, "1700000000000-1");
  await db.xadd(`${p}events`, { type: "logout" }, "1700000000001-0");
}

async function json(db, p) {
  await db.jsonset(`${p}doc`, { user: { name: "Asha", langs: ["kn", "en"] }, n: 1.5, ok: true, none: null });
  await db.jsonset(`${p}doc`, "Ravi", "$.user.friend");
}

async function geo(db, p) {
  await db.geoadd(`${p}cities`, [
    { longitude: 77.5946, latitude: 12.9716, member: "Bengaluru" },
    { longitude: -0.1276, latitude: 51.5072, member: "London" },
    { longitude: 139.6917, latitude: 35.6895, member: "Tokyo" },
  ]);
}

async function hyperloglog(db, p) {
  await db.pfadd(`${p}visitors`, ["a", "b", "c", "a", "d"]);
  await db.pfadd(`${p}visitors:2`, ["c", "e"]);
}

async function rateLimits(db, p) {
  // A 10-year period keeps the key (and its expiry) alive; the state still holds the write time.
  const period = 10 * 365 * 24 * 3600 * 1000;
  for (let i = 0; i < 3; i++) await db.rateLimit(`${p}api:asha`, { limit: 5, period });
  await db.rateLimit(`${p}api:burst`, { limit: 100, period, burst: 10, cost: 4 });
}

/** Names and values outside the Basic Multilingual Plane (UTF-16 surrogate pairs in JS). */
async function astral(db, p) {
  await db.set(`${p}emoji:😀`, "grinning 😀");
  await db.set(`${p}music:𝄞`, { clef: "𝄞", text: "𐍈 gothic" });
  await db.hset(`${p}hash:🙂`, "field:🎉", "party 🎉");
  await db.zset(`${p}zset:🏆`, "member:🥇", 1);
  await db.sadd(`${p}set:🌍`, ["🌍", "🌎", "🌏"]);
}

async function binary(db, p) {
  await db.set(`${p}bin:all-bytes`, Buffer.from(Array.from({ length: 256 }, (_, i) => i)));
  await db.set(`${p}bin:empty`, Buffer.alloc(0));
  await db.set(`${p}bin:zero-one`, Buffer.from([0, 1, 0, 1]));
  await db.hset(`${p}bin:hash`, "png-header", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await db.setbit(`${p}bitmap`, 7, 1);
  await db.setbit(`${p}bitmap`, 100, 1);
}

/**
 * Legacy records: raw JSON values with no envelope byte, as written before TTL support
 * (see legacy/node-0.x/core/codec.ts). Written with the `level` package directly, after the engine closed.
 */
const LEGACY = [
  ["s:legacy:object", '{"name":"old","n":1}'],
  ["s:legacy:string", '"plain old string"'],
  ["s:legacy:number", "12345"],
  ["s:legacy:negative", "-2.5"],
  ["s:legacy:array", '[1,"two",null]'],
  ["s:legacy:true", "true"],
  ["s:legacy:null", "null"],
  ["h:legacy%3Ahash:field", '"old field"'],
  ["s:client:app-a:legacy:object", '{"namespaced":true}'],
];

async function writeLegacy(folder) {
  const { Level } = require(require.resolve("level", { paths: [sdk] }));
  const raw = new Level(folder, { createIfMissing: false, keyEncoding: "utf8", valueEncoding: "utf8" });
  await raw.open();
  await raw.batch(LEGACY.map(([key, value]) => ({ type: "put", key, value })));
  await raw.close();
}

const BASIC = [strings, hashes, sortedSets, ttlKeys];
const FULL = [...BASIC, lists, sets, streams, json, geo, hyperloglog, rateLimits, astral, binary];

async function fillAll(db, fills) {
  for (const fill of fills) await fill(db, "");
  for (const id of SERVERS) {
    const scoped = scopedClient(db, id);
    for (const fill of fills) await fill(scoped, "");
  }
}

const KINDS = {
  basic: { fill: (db) => fillAll(db, BASIC) },
  // Everything in basic, every other data type, astral-plane names, binary values and legacy records.
  full: { fill: (db) => fillAll(db, FULL), after: writeLegacy },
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
    await KINDS[kind].fill(db);
  } finally {
    await db.close();
  }
  if (KINDS[kind].after) await KINDS[kind].after(out);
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
