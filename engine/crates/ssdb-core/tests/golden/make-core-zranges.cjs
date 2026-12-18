#!/usr/bin/env node
// Step 5.15. Capture rank and score ranges, mutations and expiry from Node 0.5.
"use strict";
const { T0, runScript } = require("./run-script.cjs");
const steps = [{ clock: T0 }];
const add = (op, ...args) => steps.push({ op, args: ["set:%", ...args] });
const scored = { withScores: true };
add("zrange", 0, -1);
for (const [key, score] of [["a", 1], ["a:b", 1], ["😀", 1], ["neg", -3.5], ["zero", 0], ["max", 8]]) {
  add("zset", key, score);
}
add("zset", "expires", -2, { ttl: 5 });
add("zincrby", "expires", 0.5);
add("zset", "ttl", 2, { ttl: 100 });
steps.push({ clock: T0 + 5 });
for (const op of ["zrange", "zrevrange"]) {
  add(op, 0, -1, scored);
  add(op, -3, -1);
  add(op, -100, -2);
  add(op, 1, 3);
  add(op, 2, 1);
  add(op, 0, -100);
  add(op, 1.5, 2);
}
for (const key of ["neg", "a", "a:b", "😀", "max", "absent"]) {
  add("zrank", key);
  add("zrevrank", key);
}
for (const [lo, hi] of [["-inf", "+inf"], ["(-3.5", "(2"], [1, 1], ["(1", 1], [8, -2], [" 0 ", "INF"], ["bad", 0], [0, "("], [null, 1]]) {
  add("zrangebyscore", lo, hi, scored);
  add("zrevrangebyscore", hi, lo);
  add("zcount", lo, hi);
}
for (const options of [{ offset: 2, count: 3, ...scored }, { count: 0 }, { count: -1 }, { offset: -1 }, { count: 1.5 }]) {
  add("zrangebyscore", "-inf", "+inf", options);
  add("zrevrangebyscore", "+inf", "-inf", options);
}
add("zincrby", "missing", 2.5);
add("zincrby", "max", -7);
add("zincrby", "a", "3");
add("zincrby", "big", Number.MAX_VALUE);
add("zincrby", "big", Number.MAX_VALUE);
add("zrange", 0, -1, scored);
add("zremrangebyscore", "(1", 2);
add("zremrangebyscore", 1, 1);
add("zremrangebyscore", 1, 1);
add("zcard");
add("zrange", 0, -1, scored);
add("zincrby", "expires", 4);
add("zrank", "expires");
runScript("core-zranges", steps);
