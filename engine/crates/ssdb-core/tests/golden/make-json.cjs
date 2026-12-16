#!/usr/bin/env node
// Writes json.jsonl: 10,000+ cases of what Node does with JSON, for the Rust port
// (ssdb-core/src/js_json.rs). One JSON object per line:
//
//   {"in": "<JSON text>", "out": "<JSON.stringify(JSON.parse(in))>"}   parse, then write
//   {"bits": "<16 hex digits>", "out": "<String(number)>"}            number → string
//
//   node engine/crates/ssdb-core/tests/golden/make-json.cjs
//
// Deterministic: a fixed-seed PRNG. Strings hold no lone surrogates (Rust strings cannot;
// js_json.rs documents what it does with them).
"use strict";
const fs = require("node:fs");
const path = require("node:path");

let seed = 0x5eed1234;
function rand() {
  // xorshift32
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 0x100000000;
}
const int = (n) => Math.floor(rand() * n);
const pick = (a) => a[int(a.length)];

const lines = [];
const bitsOf = (n) => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return b.toString("hex"); };
const addNumber = (n) => lines.push({ bits: bitsOf(n), out: String(n) });
const addText = (text) => lines.push({ in: text, out: JSON.stringify(JSON.parse(text)) });

// --- Numbers: special values, thresholds, random bit patterns, integers, short decimals.
const special = [0, -0, 1, -1, 0.1, 0.2, 0.3, 0.1 + 0.2, 1 / 3, 2 / 3, 5e-324, -5e-324, 2.2250738585072014e-308,
  Number.MAX_VALUE, Number.MIN_VALUE, Number.EPSILON, Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, 2 ** 53, 2 ** 64,
  1e21, 1e21 - 65536, 999999999999999900000, 1e-6, 1e-7, 1.5e-7, 0.000001, 0.0000001, 123e-20, 1e300, 1.7976931348623157e308,
  Infinity, -Infinity, NaN, 100, 1e2, 12345678901234567890, 0.5, 4.35, 0.000123, 1.25e-5];
for (const n of special) addNumber(n);
for (let e = -330; e <= 310; e++) { addNumber(Number(`1e${e}`)); addNumber(Number(`7.5e${e}`)); }
const buf = Buffer.alloc(8);
while (lines.length < 4000) {
  for (let i = 0; i < 8; i++) buf[i] = int(256);
  addNumber(buf.readDoubleBE(0));
  addNumber(int(2 ** 31) * (rand() < 0.5 ? -1 : 1));
  addNumber(Number((rand() * 10 ** int(12)).toFixed(int(8))));
}

// --- Hand-written texts: number forms, escapes, key order, duplicates, whitespace.
const hand = [
  "1E2", "1e+2", "1.50", "-0", "-0.0", "0.1e1", "123456789012345678901234567890", "1e400", "-1e400", "4.9e-325",
  "2.4703282292062328e-324", "2.4703282292062327e-324", "0.30000000000000004", "9007199254740993",
  '"\\u0041\\u00e9\\u4e2d\\ud83d\\ude00"', '"\\/\\b\\f\\n\\r\\t\\"\\\\"', '"\\u001f\\u0000\\u007f\\u2028\\u2029"',
  '{"b":1,"a":2}', '{"b":1,"1":2,"0":3,"a":4}', '{"10":1,"9":2,"01":3,"-1":4,"4294967294":5,"4294967295":6,"1.5":7}',
  '{"a":1,"b":2,"a":3}', '{"1":1,"1":2}', '{"__proto__":1,"constructor":2}', '{"":0}',
  " [ 1 , 2 ,\n\t3 ] ", "[]", "{}", "[[],{},[[]]]", "null", "true", "false", '""', '"plain"',
  '{"nested":{"z":[1,{"y":null,"0":false}],"x":"\\u00ff"}}',
];
for (const t of hand) addText(t);

// --- Random values, written with random indentation, so whitespace and nesting vary.
const chars = [..."abcXYZ019 _-:%/\\\"'\n\r\t\b\f", "\u0000", "\u0001", "\u001f", "\u007f", "\u0080", "é", " ", " ",
  "中", "￿", "￾", "😀", "𝄞", "\u{10ffff}", "<", ">", "&", "\u0085", "﻿"];
function randString() {
  let s = "";
  const n = int(12);
  for (let i = 0; i < n; i++) s += pick(chars);
  return s;
}
function randKey() {
  const r = rand();
  if (r < 0.2) return String(int(20));
  if (r < 0.25) return pick(["01", "-1", "1.0", "4294967295", "4294967294", "1e3", " 1"]);
  return randString();
}
function randValue(depth) {
  const r = rand();
  if (depth > 3 || r < 0.45) {
    const s = rand();
    if (s < 0.15) return null;
    if (s < 0.3) return rand() < 0.5;
    if (s < 0.65) { for (let i = 0; i < 8; i++) buf[i] = int(256); const n = rand() < 0.5 ? buf.readDoubleBE(0) : int(1e6) / 10 ** int(5); return Number.isFinite(n) ? n : 0; }
    return randString();
  }
  if (r < 0.7) return Array.from({ length: int(5) }, () => randValue(depth + 1));
  const o = {};
  for (let i = int(5); i > 0; i--) o[randKey()] = randValue(depth + 1);
  return o;
}
while (lines.length < 10500) addText(JSON.stringify(randValue(0), null, pick([0, 0, 1, 2, "\t"])));

const file = path.join(__dirname, "json.jsonl");
fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
console.log(`wrote ${lines.length} cases`);
