#!/usr/bin/env node
// Writes core-basics.json: a script of get / set / del / exists calls, what Node 0.5 returns
// for each, and every record the folder holds afterwards, for the Rust Core (step 5.6).
//
//   node engine/crates/ssdb-core/tests/golden/make-core-basics.cjs
//
// Steps are {clock: ms} (sets Date.now) or {op, args} with args in the $ssdb wire form.
// Results are JSON.stringify(toWire(result)), or {error: "<Error name>: <message>"}.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "../../../../..");
const { connect } = require(path.join(root, "sdk/dist/cjs/core/index.js"));
const { toWire, fromWire } = require(path.join(root, "sdk/dist/cjs/core/wire-json.js"));

const T0 = 1700000000000;
const buf = (hex) => ({ $ssdb: "buffer", base64: Buffer.from(hex, "hex").toString("base64") });
const steps = [
  { clock: T0 },
  { op: "get", args: ["missing"] },
  { op: "exists", args: ["missing"] },
  { op: "set", args: ["a", "hello"] },
  { op: "get", args: ["a"] },
  { op: "exists", args: ["a"] },
  { op: "set", args: ["obj", { x: 1, 2: [true, null, 1.5e-7], nested: { "": "", "$ssdb": "kept" } }] },
  { op: "get", args: ["obj"] },
  { op: "set", args: ["num", -0] },
  { op: "set", args: ["big", 1e21] },
  { op: "set", args: ["nul", null] },
  { op: "set", args: ["undef", { $ssdb: "undefined" }] },
  { op: "get", args: ["undef"] },
  { op: "set", args: ["bytes", buf("000102ff")] },
  { op: "get", args: ["bytes"] },
  { op: "set", args: ["nested-bytes", { b: buf("6869") }] },
  { op: "get", args: ["nested-bytes"] },
  { op: "set", args: ["ключ", "значение"] },
  { op: "set", args: ["😀", "emoji key"] },
  { op: "set", args: ["a:b", "colon"] },
  { op: "set", args: ["", "empty key"] },
  { op: "get", args: [""] },
  { op: "set", args: ["long", "x".repeat(5000)] },
  // TTL
  { op: "set", args: ["t", "temp", { ttl: 5000 }] },
  { op: "set", args: ["t2", "temp2", { ttl: 0.5 }] },
  { op: "set", args: ["t3", "temp3", { ttl: 10000 }] },
  { op: "set", args: ["t3", "overwritten without ttl"] },
  { op: "set", args: ["t4", "temp4", { ttl: 10000 }] },
  { op: "set", args: ["t4", "keep", { keepTtl: true }] },
  { op: "set", args: ["t5", "temp5", { ttl: 10000 }] },
  { op: "set", args: ["t5", "replace ttl", { ttl: 20000, get: true }] },
  { op: "get", args: ["t"] },
  // nx / xx / get
  { op: "set", args: ["a", "nx refused", { nx: true }] },
  { op: "set", args: ["fresh", "nx ok", { nx: true }] },
  { op: "set", args: ["absent", "xx refused", { xx: true }] },
  { op: "set", args: ["a", "xx ok", { xx: true }] },
  { op: "set", args: ["a", "with get", { get: true }] },
  { op: "set", args: ["nothing", "get on missing", { get: true }] },
  { op: "set", args: ["a", "nx get refused", { nx: true, get: true }] },
  // errors
  { op: "set", args: ["e", "x", { nx: true, xx: true }] },
  { op: "set", args: ["e", "x", { keepTtl: true, ttl: 5 }] },
  { op: "set", args: ["e", "x", { ttl: -1 }] },
  { op: "set", args: ["e", "x", { ttl: 1e300 }] },
  { op: "del", args: ["a", { type: "bogus" }] },
  // del
  { op: "del", args: ["a"] },
  { op: "del", args: ["a"] },
  { op: "exists", args: ["a"] },
  { op: "del", args: ["obj", { type: "hash" }] },
  { op: "del", args: ["obj", { type: "string" }] },
  { op: "del", args: ["t5"] },
  // time passes: t expires (deleted on read), t2 too, t4 keeps its ttl
  { clock: T0 + 6000 },
  { op: "exists", args: ["t"] },
  { op: "get", args: ["t"] },
  { op: "get", args: ["t2"] },
  { op: "del", args: ["t2"] },
  { op: "get", args: ["t4"] },
  { clock: T0 + 11000 },
  { op: "get", args: ["t4"] },
  { op: "get", args: ["t3"] },
];

(async () => {
  let now = T0;
  Date.now = () => now;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ssdb-golden-core-"));
  const folder = path.join(dir, "db");
  const db = await connect(folder, { ttl: { cleanupInterval: 1e9 } });
  const results = [];
  for (const step of steps) {
    if (step.clock !== undefined) { now = step.clock; results.push(null); continue; }
    try {
      const value = await db[step.op](...step.args.map(fromWire));
      results.push(JSON.stringify(toWire(value)));
    } catch (e) {
      results.push({ error: `${e.name}: ${e.message}` });
    }
  }
  await db.close();
  const { execFileSync } = require("node:child_process");
  const dump = execFileSync(process.execPath, [path.join(root, "conformance/corpus/dump-corpus.cjs"), folder], { encoding: "utf8" });
  fs.rmSync(dir, { recursive: true, force: true });
  const records = dump.split("\n").filter(Boolean);
  const file = path.join(__dirname, "core-basics.json");
  fs.writeFileSync(file, JSON.stringify({ steps, results, records }, null, 1) + "\n");
  console.log(`wrote ${steps.length} steps, ${records.length} records`);
})();
