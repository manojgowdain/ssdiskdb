#!/usr/bin/env node
// Writes core-multi.json: mget, mset, msetnx, mdelete and batch as Node 0.5 does them,
// with their counts, errors and the TTL rows they leave (step 5.12). See run-script.cjs.
//
//   node engine/crates/ssdb-core/tests/golden/make-core-multi.cjs
"use strict";
const { T0, runScript } = require("./run-script.cjs");

const steps = [{ clock: T0 }];
const add = (op, ...args) => steps.push({ op, args });
add("mget", []);
add("mget", ["a", "b"]);
add("mset", []);
add("mset", [["a", 1], ["b", "two"], ["c", { $ssdb: "buffer", base64: "AAE=" }]]);
add("mget", ["a", "b", "c", "missing", "a"]);
add("mset", [{ key: "t1", value: "x", ttl: 1000 }, { key: "t2", value: [1, 2], ttl: 5000 }, ["p", null]]);
add("mset", [["d", 1], ["d", 2], { key: "d", value: 3 }]);
add("get", "d");
add("mset", [[5, "five"], [], [true, "yes"]]);
add("mget", ["5", "undefined", "true"]);
add("mset", [{ key: "bad", value: 1, ttl: -1 }]);
add("mset", [{ key: "bad", value: 1, ttl: "10" }]);
add("mset", [{ key: "bad", value: 1, ttl: null }]);
add("mset", [{ key: "ok", value: 1 }, { key: "bad", value: 1, ttl: Infinity }]);
add("mget", ["ok", "bad"]);
add("mset", [["t1", "again"]]);
add("ttl", "t1");
// msetnx
add("msetnx", []);
add("msetnx", [["n1", 1], ["n2", 2]]);
add("msetnx", [["n2", 9], ["n3", 3]]);
add("mget", ["n1", "n2", "n3"]);
add("msetnx", [["n4", 4], ["n4", 5]]);
add("get", "n4");
add("msetnx", [[5, 1]]);
add("msetnx", [{ key: "n5", value: 1, ttl: -5 }, [6, 1]]);
add("msetnx", [["n6", 1], [7, 1]]);
add("msetnx", [{ key: "n7", value: 1, ttl: 100 }]);
// mdelete
add("mdelete", []);
add("mdelete", ["a", "a", "missing", "b"]);
add("mget", ["a", "b", "c"]);
add("mdelete", ["t2"]);
// batch
add("batch", []);
add("batch", [{ type: "set", key: "b1", value: 1 }, { type: "set", key: "b2", value: "x", ttl: 2000 }, { type: "delete", key: "c" }, { type: "delete", key: "nothing" }]);
add("batch", [{ type: "set", key: "b3", value: 1 }, { type: "delete", key: "b3" }, { type: "set", key: "b4", value: 1 }, { type: "set", key: "b4", value: 2 }]);
add("mget", ["b1", "b2", "b3", "b4", "c"]);
add("batch", [{ type: "put", key: "x" }]);
add("batch", [{ type: "set", key: 5 }]);
add("batch", [{ type: "set", key: "x", value: 1, ttl: -1 }]);
add("batch", [{ type: "set", key: "x", value: 1, ttl: -1 }, { type: "get", key: "y" }]);
add("batch", [{ type: "delete", key: "y", ttl: -1 }]);
add("batch", [{ type: "set", key: "b5" }]);
add("mget", ["b5"]);
// expiry
steps.push({ clock: T0 + 1500 });
add("mget", ["t1", "t2", "n7", "b2"]);
steps.push({ clock: T0 + 6000 });
add("mget", ["t2", "b2", "b2"]);
add("msetnx", [["b2", "new"]]);
add("get", "b2");
add("records");

runScript("core-multi", steps);
