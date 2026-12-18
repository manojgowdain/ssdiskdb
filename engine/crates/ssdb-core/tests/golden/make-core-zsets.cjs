#!/usr/bin/env node
// Step 5.14. Capture Node's member operations and the score and TTL index rows.
"use strict";
const { T0, runScript } = require("./run-script.cjs");
const steps = [{ clock: T0 }];
const name = "a:%b";
const add = (op, ...args) => steps.push({ op, args: [name, ...args] });

add("zcard");
for (const op of ["zget", "zscore", "zdel", "zrem"]) add(op, "missing");
add("zset", "a:1", -2.5, { ttl: 10 });
add("zset", "😀", -2.5);
add("zset", "zero", 0);
steps.push({ op: "zset", args: [name + "x", "zero", 7] });
add("zcard");
add("zget", "a:1");
add("zscore", "zero");
steps.push({ op: "records", args: [] });
add("zset", "a:1", 3.25, { ttl: 20 });
add("zset", "a:1", 3.25);
for (const bad of [Infinity, NaN, "2"]) add("zset", "a:1", bad, { ttl: -1 });
add("zset", "a:1", 4, { ttl: "1" });
add("zscore", "a:1");
add("zcard");
add("zdel", "😀");
add("zrem", "zero");
add("zset", "temp", 2, { ttl: 5 });
add("zrem", "temp");
for (const key of ["read", "delete", "sweep"]) add("zset", key, 5, { ttl: 10 });
steps.push({ clock: T0 + 10 });
add("zcard");
steps.push({ op: "records", args: [] });
add("zget", "read");
add("zdel", "delete");
steps.push({ op: "records", args: [] }, { op: "sweep", args: [] });
add("zcard");
runScript("core-zsets", steps);
