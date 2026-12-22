#!/usr/bin/env node
// Writes codec.json: how Node 0.5's legacy/node-0.x/core/codec.ts decodes every record of the 0.5 corpus
// (conformance/corpus/*.dump), for the Rust port (ssdb-core/src/codec.rs).
//
//   node engine/crates/ssdb-core/tests/golden/make-codec.cjs
//
// Each entry: { corpus, key (hex), expiresAt (number or null), payload (hex), version, legacy }.
"use strict";
const { dist } = require("./sdk-dir.cjs");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../../../../..");
const codec = require(dist("core/codec.js"));

const out = [];
for (const corpus of ["v0.5-basic", "v0.5-full"]) {
  const dump = fs.readFileSync(path.join(root, "conformance/corpus", `${corpus}.dump`), "utf8");
  for (const line of dump.split("\n").filter(Boolean)) {
    const [key, value] = line.split("\t");
    const raw = Buffer.from(value, "hex");
    const d = codec.decodeRecord(raw);
    out.push({
      corpus,
      key,
      expiresAt: d.expiresAt ?? null,
      payload: d.payload.toString("hex"),
      version: d.version,
      legacy: codec.isLegacyRecord(raw),
    });
  }
}
// Encoding, including the edge cases of the envelope.
const encode = [];
for (const [payload, expiresAt] of [["", null], ["00", null], ["7b7d", 0], ["0022612022", 1], ["01ff", 4102444800000], ["", 9007199254740991], ["00", 1.9]]) {
  encode.push({ payload, expiresAt, out: codec.encodeRecord(Buffer.from(payload, "hex"), expiresAt ?? undefined).toString("hex") });
}
// Odd inputs: empty, truncated TTL records, legacy JSON.
const decode = [];
for (const raw of ["", "01", "0100000000", "0100000000000000", "010000000000000005", "01000000000000000500", "00", "7b7d", "2268692022", "74727565", "ff00"]) {
  const d = codec.decodeRecord(Buffer.from(raw, "hex"));
  decode.push({ raw, expiresAt: d.expiresAt ?? null, payload: d.payload.toString("hex"), version: d.version, legacy: codec.isLegacyRecord(Buffer.from(raw, "hex")) });
}
const file = path.join(__dirname, "codec.json");
fs.writeFileSync(file, JSON.stringify({ corpus: out, encode, decode }, null, 1) + "\n");
console.log(`wrote ${out.length} corpus records, ${encode.length} encodings, ${decode.length} decodings`);
