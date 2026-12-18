#!/usr/bin/env node
// Step 5.18. Generate bit operation results and raw string records using Node 0.5.
"use strict";
const { T0, runScript } = require("./run-script.cjs");
const steps = [{ clock: T0 }];
const add = (op, ...args) => steps.push({ op, args });
const field = (operation, offset, value) => ({ operation, offset, value });
add("getbit", "missing", 0);
add("bitcount", "missing");
for (const offset of [-1, 0.5, "5", 2 ** 26, 2 ** 32]) {
  add("getbit", "a", offset);
  add("setbit", "a", offset, 1);
}
for (const v of [-1, 2, true, "1"]) add("setbit", "a", 0, v);
for (const i of [0, 7, 8, 30, 8]) add("setbit", "a", i, 1);
add("setbit", "a", 7, 0);
add("setbit", "a", 39, 0);
add("get", "a");
add("bitcount", "a");
add("set", "text", "é😀");
add("getbit", "text", 0);
add("bitcount", "text");
add("setbit", "text", 0, 0);
add("get", "text");
add("set", "obj", { x: 1 });
add("bitcount", "obj");
add("getbit", "obj", 1);
add("setbit", "obj", 1, 1);
add("get", "obj");
add("set", "b", { $ssdb: "buffer", base64: "/w8=" });
for (const op of ["AND", "OR", "XOR"]) {
  add("bitop", op, op, ["a", "b", "obj"]);
  add("get", op);
  add("bitop", op, "missing-" + op, ["missing", "a"]);
  add("get", "missing-" + op);
}
add("bitop", "NOT", "a", ["b"]);
add("bitop", "OR", "a", []);
add("pexpire", "b", 20);
add("bitop", "XOR", "b", ["b", "b"]);
add("pttl", "b");
add("get", "b");
add("bitfield", "a", []);
for (const bad of [field("GET", -1), field("SET", 2 ** 26, 1), field("BAD", 0)]) {
  add("bitfield", "untouched", [field("SET", 0, 1), bad]);
  add("exists", "untouched");
}
add("pexpire", "a", 10);
add("bitfield", "a", [
  field("GET", 0), field("INCRBY", 0), field("INCRBY", 0, -1), field("GET", 0),
  field("SET", 8), field("SET", 15, 7), field("INCRBY", 15, -3), field("GET", 15)
]);
add("get", "a");
add("pttl", "a");
steps.push({ clock: T0 + 10 });
add("getbit", "a", 15);
add("bitcount", "a");
add("bitfield", "a", [field("INCRBY", 11), field("SET", 8, 1), field("GET", 8)]);
add("get", "a");
runScript("core-bits", steps);
