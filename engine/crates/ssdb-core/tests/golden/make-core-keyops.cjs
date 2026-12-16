#!/usr/bin/env node
// Writes core-keyops.json: type, rename, renamenx, keys(pattern), randomkey, dbsize and
// flushall as Node 0.5 does them (step 5.10). See run-script.cjs for the format.
//
//   node engine/crates/ssdb-core/tests/golden/make-core-keyops.cjs
"use strict";
const { T0, runScript } = require("./run-script.cjs");

const patterns = ["*", "user:*", "user:?", "*:1", "?", "??", "a*c", "*😀*", "a.c", "[ab]", "*\n*", "line*", "*x", "", "client:*"];
const steps = [
  { clock: T0 },
  { op: "randomkey", args: [] },
  { op: "dbsize", args: [] },
  { op: "keys", args: [] },
  { op: "type", args: ["nope"] },
  ...["user:1", "user:2", "user:10", "abc", "a.c", "[ab]", "a", "😀", "x😀y", "line\nbreak", "z", "client:srv:hidden", "client:%3A%3A1:k"]
    .map((k) => ({ op: "set", args: [k, `v-${k}`] })),
  { op: "set", args: ["temp", "t", { ttl: 1000 }] },
  { op: "type", args: ["user:1"] },
  ...patterns.map((p) => ({ op: "keys", args: [p] })),
  { op: "dbsize", args: [] },
  // rename
  { op: "rename", args: ["user:1", "user:1"] },
  { op: "rename", args: ["missing", "other"] },
  { op: "rename", args: ["temp", "temp2"] },
  { op: "ttl", args: ["temp2"] },
  { op: "get", args: ["temp"] },
  { op: "rename", args: ["user:2", "abc"] },
  { op: "get", args: ["abc"] },
  { op: "set", args: ["withttl", "w", { ttl: 5000 }] },
  { op: "rename", args: ["a", "withttl"] },
  { op: "ttl", args: ["withttl"] },
  { op: "renamenx", args: ["z", "abc"] },
  { op: "renamenx", args: ["z", "z"] },
  { op: "renamenx", args: ["z", "zz"] },
  { op: "renamenx", args: ["missing", "m2"] },
  { op: "type", args: ["zz"] },
  { op: "keys", args: ["*"] },
  { clock: T0 + 2000 },
  { op: "keys", args: ["temp*"] },
  { op: "rename", args: ["temp2", "temp3"] },
  { op: "dbsize", args: [] },
  // one key left: randomkey is deterministic
  { op: "flushall", args: [] },
  { op: "keys", args: [] },
  { op: "dbsize", args: [] },
  { op: "set", args: ["only", 1] },
  { op: "randomkey", args: [] },
];

runScript("core-keyops", steps);
