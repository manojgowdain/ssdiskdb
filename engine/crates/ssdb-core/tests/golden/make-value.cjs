#!/usr/bin/env node
// Writes value.json: how Node 0.5 decodes every data payload of the 0.5 corpus
// (decodePayload, then toWire and JSON.stringify), and the bytes encodePayload writes back,
// for the Rust port (ssdb-core/src/value.rs). Also wire-format cases for toWire/fromWire.
//
//   node engine/crates/ssdb-core/tests/golden/make-value.cjs
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../../../../..");
const core = require(path.join(root, "sdk/dist/cjs/core/index.js"));
const codec = require(path.join(root, "sdk/dist/cjs/core/codec.js"));
const keys = require(path.join(root, "sdk/dist/cjs/core/keys.js"));
const { toWire, fromWire } = require(path.join(root, "sdk/dist/cjs/core/wire-json.js"));
const proto = core.DatabaseCore.prototype;
const decodePayload = (p) => proto.decodePayload.call(null, p);
const encodePayload = (v) => proto.encodePayload.call(null, v);

const payloads = [];
for (const corpus of ["v0.5-basic", "v0.5-full"]) {
  const dump = fs.readFileSync(path.join(root, "conformance/corpus", `${corpus}.dump`), "utf8");
  for (const line of dump.split("\n").filter(Boolean)) {
    const [keyHex, valueHex] = line.split("\t");
    const key = Buffer.from(keyHex, "hex").toString("utf8");
    if (!keys.parseStorageKey(key)) continue; // index rows and config are not values
    const { payload } = codec.decodeRecord(Buffer.from(valueHex, "hex"));
    let entry;
    try {
      const value = decodePayload(payload);
      entry = { wire: JSON.stringify(toWire(value)) ?? null, encoded: encodePayload(value).toString("hex") };
    } catch (e) {
      entry = { error: e.name };
    }
    payloads.push({ corpus, key, payload: payload.toString("hex"), ...entry });
  }
}

// Odd payloads: legacy markers, invalid JSON, invalid UTF-8, empty.
const odd = [];
const oddInputs = ["", "00", "01", "02", "0068656c6c6f", "00226869", "7b7d", "6e756c6c", "ff", "00ff22", "0022e282ac22",
  Buffer.from("gcm:v1:abc").toString("hex"), Buffer.from("ssdiskdb:bytes:aGk=").toString("hex"),
  "00" + Buffer.from("ssdiskdb:bytes:AAEC/w==").toString("hex"), "00" + Buffer.from('"ssdiskdb:bytes:aGk="').toString("hex"),
  "00" + Buffer.from(" 1 ").toString("hex"), "00" + Buffer.from('{"$ssdb":"buffer","base64":"aGk="}').toString("hex")];
for (const hex of oddInputs) {
  try {
    const value = decodePayload(Buffer.from(hex, "hex"));
    odd.push({ payload: hex, wire: JSON.stringify(toWire(value)) ?? null, encoded: encodePayload(value).toString("hex") });
  } catch (e) {
    odd.push({ payload: hex, error: e.name });
  }
}

// Wire round trips: a wire text, what fromWire gives (as storage JSON), and toWire again.
const wire = [];
const wireInputs = [
  "null", "1", '"s"', "[1,null]", '{"$ssdb":"undefined"}', '[{"$ssdb":"undefined"},1]', '{"a":{"$ssdb":"undefined"},"b":2}',
  '{"$ssdb":"buffer","base64":"AAEC/w=="}', '{"x":{"$ssdb":"buffer","base64":"aGk="}}', '[{"$ssdb":"buffer","base64":""}]',
  '{"$ssdb":"object","value":{"$ssdb":"buffer","n":1}}', '{"$ssdb":"buffer"}', '{"$ssdb":"other","a":1}', '{"$ssdb":"buffer","base64":1}',
  '{"$ssdb":"object","value":[1]}', '{"$ssdb":"buffer","base64":"aG k=\\n"}', '{"$ssdb":"buffer","base64":"-_8"}',
  '{"b":1,"2":2,"a":{"1":1,"0":0}}', '{"__proto__":{"x":1}}',
];
for (const text of wireInputs) {
  const value = fromWire(JSON.parse(text));
  const stored = value === undefined ? "null" : Buffer.isBuffer(value) ? null : JSON.stringify(value);
  wire.push({
    in: text,
    payload: encodePayload(value).toString("hex"),
    stored,
    wire: JSON.stringify(toWire(value)) ?? null,
  });
}

const file = path.join(__dirname, "value.json");
fs.writeFileSync(file, JSON.stringify({ payloads, odd, wire }, null, 1) + "\n");
console.log(`wrote ${payloads.length} corpus payloads, ${odd.length} odd payloads, ${wire.length} wire cases`);
