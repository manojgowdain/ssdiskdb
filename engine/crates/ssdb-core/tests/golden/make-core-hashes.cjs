#!/usr/bin/env node
// Writes core-hashes.json: the 11 hash operations as Node 0.5 does them, one record per
// field, with their TTL rows, errors and expired fields (step 5.13). See run-script.cjs.
//
//   node engine/crates/ssdb-core/tests/golden/make-core-hashes.cjs
"use strict";
const { T0, runScript } = require("./run-script.cjs");

const buf = (base64) => ({ $ssdb: "buffer", base64 });
const steps = [{ clock: T0 }];
const add = (op, ...args) => steps.push({ op, args });
// hset / hget / hdel
add("hget", "h", "a");
add("hset", "h", "a", 1);
add("hset", "h", "b", { x: [1, "two"] });
add("hset", "h", "c", buf("AAEC"));
add("hget", "h", "a");
add("hget", "h", "b");
add("hget", "h", "c");
add("hget", "h", "missing");
add("hset", "h", "t", "temp", { ttl: 1000 });
add("hset", "h", "t", "temp2", { ttl: 3000 });
add("hset", "h", "bad", 1, { ttl: -1 });
add("hset", "h", "bad", 1, { ttl: Infinity });
add("hset", "h", "bad", 1, { ttl: "5" });
add("hget", "h", "bad");
add("hdel", "h", "c");
add("hdel", "h", "c");
add("hdel", "nohash", "x");
// field and name escaping, key order of the result object
add("hset", "n:a%b", "f:1", "colon");
add("hset", "n:a%b", "10", "ten");
add("hset", "n:a%b", "2", "two");
add("hset", "n:a%b", "01", "zero-one");
add("hset", "n:a%b", "__proto__", "proto");
add("hset", "n:a%b", "", "empty");
add("hset", "n:a%b", "😀", "astral");
add("hset", "n:a%b", "é", "accent");
add("hgetall", "n:a%b");
add("hkeys", "n:a%b");
add("hvals", "n:a%b");
add("hlen", "n:a%b");
add("hget", "n:a%b", "😀");
add("hexists", "n:a%b", "😀");
add("hgetall", "n");
add("hgetall", "nohash");
add("hkeys", "nohash");
add("hvals", "nohash");
add("hlen", "nohash");
// hmget
add("hmget", "h", ["a", "b", "missing", "a"]);
add("hmget", "h", []);
add("hmget", "nohash", ["a"]);
add("hmget", "n:a%b", [10, 2, null, true]);
add("hmget", "h", "a");
add("hmget", "h", null);
add("hmget", "h", { a: 1 });
// hmset
add("hmset", "m", {});
add("hmset", "m", {}, { ttl: -1 });
add("hmset", "m", { z: 1, y: "two", 5: [3], 1: null });
add("hgetall", "m");
add("hmset", "m", { z: "again", w: true }, { ttl: 2000 });
add("hmset", "m", ["x"]);
add("hmset", "m", "str");
add("hmset", "m", null);
add("hmset", "m", 5);
add("hmset", "m", { a: 1 }, { ttl: -5 });
add("hmset", "mb", buf("CQo="));
add("hgetall", "mb");
add("hgetall", "m");
// hexists
add("hexists", "h", "a");
add("hexists", "h", "c");
add("hexists", "nohash", "a");
// hincrby
add("hincrby", "i", "n", 5);
add("hincrby", "i", "n", -7);
add("hset", "i", "s", "40");
add("hincrby", "i", "s", 2);
add("hset", "i", "neg", "-3");
add("hincrby", "i", "neg", 1);
add("hset", "i", "word", "abc");
add("hincrby", "i", "word", 1);
add("hset", "i", "float", 1.5);
add("hincrby", "i", "float", 1);
add("hincrby", "i", "n", 1.5);
add("hincrby", "i", "n", "3");
add("hincrby", "i", "n", Infinity);
add("hset", "i", "big", 9007199254740990);
add("hincrby", "i", "big", 1);
add("hincrby", "i", "big", 1);
add("hset", "i", "ttl", 10, { ttl: 2500 });
add("hincrby", "i", "ttl", 1);
add("hgetall", "i");
// expiry: t (3000), m.z/m.w (2000), i.ttl (2500)
steps.push({ clock: T0 + 2000 });
add("hgetall", "m");
add("hkeys", "m");
add("hlen", "m");
add("hmget", "m", ["z", "w", "y"]);
add("hexists", "m", "z");
add("hvals", "m");
steps.push({ clock: T0 + 2600 });
add("hget", "i", "ttl");
add("hincrby", "i", "ttl", 1);
steps.push({ clock: T0 + 3000 });
add("hget", "h", "t");
add("hdel", "h", "t");
add("hgetall", "h");
add("records");
add("sweep");

runScript("core-hashes", steps);
