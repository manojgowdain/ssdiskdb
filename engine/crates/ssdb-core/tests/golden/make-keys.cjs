#!/usr/bin/env node
// Writes keys.json: what Node 0.5's legacy/node-0.x/core/keys.ts returns for a set of inputs, so the
// Rust port (ssdb-core/src/keys.rs) can be checked against it.
//
//   cd legacy/node-0.x && npm run build && cd .. && node engine/crates/ssdb-core/tests/golden/make-keys.cjs
//
// Each entry is { fn, args, out }: `out` is the return value (null for undefined).
"use strict";
const { dist } = require("./sdk-dir.cjs");
const fs = require("node:fs");
const path = require("node:path");
const keys = require(dist("core/keys.js"));

const names = [
  "", "a", "user:1", "a:b", "a%b", "%3A", "%25", "a%3Ab", "::", "%", ":", "100%:done",
  "ключ", "名前", "😀", "a😀:b", "￿", "client:srv:k", "client::1:k", "client:a%3Ab:key",
  "client:", "client:x", "sp ace", "slash/key", "tab\tkey",
];
const fields = [undefined, "", "f", "f:g", "%", "😀"];
const kinds = ["s", "h", "z", "l", "st", "pf", "geo", "x", "json", "rl"];
const serverIds = ["", "srv", "::1", "a:b", "50%", "%3A", "127.0.0.1:8971", "😀"];
const scores = [
  0, -0, 1, -1, 0.5, -0.5, 1.5, 100, -100, 1e-300, -1e-300, 5e-324, -5e-324, 1e300, -1e300,
  Number.MAX_VALUE, -Number.MAX_VALUE, Number.MAX_SAFE_INTEGER, Infinity, -Infinity, NaN, 3.141592653589793,
];
const times = [0, -5, 1, 999, 1700000000000, 4102444800000, 9007199254740991];
const rawKeys = [
  "", "s", "s:", "s:a", "s:a:b", "h:a", "h:a:", "h:a:f", "h:a%3Ab:f:g", "z:set:m", "zs:set:x", "l:list",
  "st:s", "pf:p", "geo:g", "x:stream", "json:doc", "rl:r", "q:unknown", "ttl/0000000000000000001/s:a",
  "config:x", "s:client:srv:k", "h:client:srv:k:f", "z:client:a%3Ab:k:m", "h:%25:x", "zs:a:",
];

const out = [];
const add = (fn, ...args) => {
  const value = keys[fn](...args);
  out.push({ fn, args: args.map((a) => (a === undefined ? null : a)), out: value === undefined ? null : value });
};

for (const n of names) {
  add("escapeKeyName", n);
  add("unescapeKeyName", n);
  add("serverNamespacePrefix", n);
  add("decodeServerId", n);
  add("splitNamespace", n);
  add("configKey", n);
  add("zsetIndexPrefix", n);
  add("zsetIndexEnd", n);
  add("zsetIndexNamePrefix", n);
  for (const k of kinds) {
    add("storagePrefix", k, n);
    for (const f of fields) add("storageKey", k, n, f);
  }
  for (const kind of ["string", "hash", "zset"]) {
    for (const f of fields) {
      add("dataKey", kind, n, f);
      for (const id of serverIds) add("clientDataKey", kind, id, n, f);
    }
  }
}
for (const raw of [...rawKeys, ...names.map((n) => `h:${keys.escapeKeyName(n)}:f`)]) {
  add("parseStorageKey", raw);
  add("readableStorageKey", raw);
  add("parseKind", raw);
  add("isDerivedKey", raw);
  add("parseAnyZsetIndexKey", raw);
}
// encodeScore of NaN: JSON has no NaN, so scores travel as strings.
for (const s of scores) {
  const hex = keys.encodeScore(s);
  out.push({ fn: "encodeScore", args: [String(Object.is(s, -0) ? "-0" : s)], out: hex });
  const back = keys.decodeScore(hex);
  out.push({ fn: "decodeScore", args: [hex], out: Object.is(back, -0) ? "-0" : String(back) });
  for (const n of ["set", "a:b", "😀"]) {
    for (const m of ["", "m", "m:n", "😀"]) {
      const key = keys.zsetIndexKey(n, s, m);
      out.push({ fn: "zsetIndexKey", args: [n, String(s), m], out: key });
      const parsed = keys.parseAnyZsetIndexKey(key);
      out.push({ fn: "parseAnyZsetIndexKey", args: [key], out: { ...parsed, score: String(parsed.score) } });
      const p = keys.parseZsetIndexKey(key, keys.zsetIndexPrefix(n));
      out.push({ fn: "parseZsetIndexKey", args: [key, keys.zsetIndexPrefix(n)], out: { ...p, score: String(p.score) } });
    }
  }
}
// The score encoding must sort like the numbers.
const sorted = scores.filter((s) => !Number.isNaN(s)).sort((a, b) => a - b).map(keys.encodeScore);
out.push({ fn: "sortedScores", args: [], out: sorted });
for (const t of times) {
  for (const k of ["s:a", "h:client:srv:k:f", "s:slash/key"]) add("ttlIndexKey", t, k);
  if (t >= 0) add("ttlIndexRange", t);
}
for (const k of kinds) out.push({ fn: "KIND_TYPE_NAMES", args: [k], out: keys.KIND_TYPE_NAMES[k] });
out.push({ fn: "DATA_PREFIXES", args: [], out: keys.DATA_PREFIXES });
out.push({ fn: "DERIVED_PREFIXES", args: [], out: keys.DERIVED_PREFIXES });

// parseAnyZsetIndexKey's score is a number: keep it as a string like the others.
for (const e of out) {
  if (e.fn === "parseAnyZsetIndexKey" && e.out && typeof e.out.score === "number") e.out.score = String(e.out.score);
}

const file = path.join(__dirname, "keys.json");
fs.writeFileSync(file, JSON.stringify(out, null, 0).replace(/\},\{/g, "},\n{") + "\n");
console.log(`wrote ${out.length} cases to ${path.relative(process.cwd(), file)}`);
