#!/usr/bin/env node
// Writes core-strings.json: setnx, getset, append, strlen, incr, decr, incrby, decrby as
// Node 0.5 does them, errors included (step 5.9). See run-script.cjs for the format.
//
//   node engine/crates/ssdb-core/tests/golden/make-core-strings.cjs
"use strict";
const { T0, runScript } = require("./run-script.cjs");
const MAX = Number.MAX_SAFE_INTEGER;

const steps = [
  { clock: T0 },
  // setnx / getset
  { op: "setnx", args: ["n1", "first"] },
  { op: "setnx", args: ["n1", "second"] },
  { op: "get", args: ["n1"] },
  { op: "setnx", args: ["n2", "temp", { ttl: 5000 }] },
  { op: "ttl", args: ["n2"] },
  { op: "getset", args: ["g1", "a"] },
  { op: "getset", args: ["g1", { b: 2 }] },
  { op: "getset", args: ["g1", "c", { ttl: 7000 }] },
  { op: "ttl", args: ["g1"] },
  { op: "getset", args: ["g1", "d"] },
  { op: "ttl", args: ["g1"] },
  // append / strlen
  { op: "append", args: ["s", "héllo"] },
  { op: "append", args: ["s", " wörld 😀"] },
  { op: "get", args: ["s"] },
  { op: "strlen", args: ["s"] },
  { op: "strlen", args: ["missing"] },
  { op: "append", args: ["s", 5] },
  { op: "set", args: ["num", 42] },
  { op: "append", args: ["num", "x"] },
  { op: "strlen", args: ["num"] },
  { op: "set", args: ["exp", "e", { ttl: 9000 }] },
  { op: "append", args: ["exp", "f"] },
  { op: "ttl", args: ["exp"] },
  // counters
  { op: "incr", args: ["c"] },
  { op: "incr", args: ["c"] },
  { op: "incrby", args: ["c", 10] },
  { op: "decr", args: ["c"] },
  { op: "decrby", args: ["c", 5] },
  { op: "decr", args: ["c", 3] },
  { op: "incr", args: ["c", -100] },
  { op: "get", args: ["c"] },
  { op: "incr", args: ["c", 1.5] },
  { op: "incrby", args: ["c", "5"] },
  { op: "incr", args: ["c", null] },
  { op: "decrby", args: ["c", MAX + 1] },
  { op: "set", args: ["sd", "+17"] },
  { op: "incr", args: ["sd"] },
  { op: "set", args: ["sz", "007"] },
  { op: "incr", args: ["sz"] },
  { op: "set", args: ["neg0", "-0"] },
  { op: "incr", args: ["neg0", 0] },
  { op: "set", args: ["bad", "12a"] },
  { op: "incr", args: ["bad"] },
  { op: "set", args: ["huge", "99999999999999999999"] },
  { op: "incr", args: ["huge"] },
  { op: "set", args: ["flt", 1.5] },
  { op: "incr", args: ["flt"] },
  { op: "set", args: ["obj", { a: 1 }] },
  { op: "decr", args: ["obj"] },
  { op: "set", args: ["max", MAX] },
  { op: "incr", args: ["max"] },
  { op: "get", args: ["max"] },
  { op: "set", args: ["min", -MAX] },
  { op: "decr", args: ["min"] },
  { op: "decrby", args: ["min", -MAX] },
  { op: "set", args: ["cnt", 1, { ttl: 4000 }] },
  { op: "incr", args: ["cnt"] },
  { op: "ttl", args: ["cnt"] },
  { clock: T0 + 4000 },
  { op: "incr", args: ["cnt"] },
  { op: "ttl", args: ["cnt"] },
  { op: "strlen", args: ["n2"] },
  { op: "append", args: ["n2", "new"] },
  { op: "ttl", args: ["n2"] },
];

runScript("core-strings", steps);
