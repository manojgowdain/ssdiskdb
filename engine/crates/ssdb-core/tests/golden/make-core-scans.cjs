#!/usr/bin/env node
// Writes core-scans.json: scan, streamScan, scanKeys, getAllKeys and getAllKeysPage as Node
// 0.5 does them, with their cursor strings and errors (step 5.11). See run-script.cjs.
//
//   node engine/crates/ssdb-core/tests/golden/make-core-scans.cjs
"use strict";
const { T0, runScript } = require("./run-script.cjs");

const steps = [{ clock: T0 }];
const add = (op, ...args) => steps.push({ op, args });
add("scan", {});
add("scanKeys", {});
add("getAllKeys");
add("getAllKeysPage", {});
for (const k of ["user:1", "user:2", "user:3", "user:10", "users", "u", "app:x", "😀", "￿", "zeta", "client:srv:a", "client:srv:b", "client:%3A%3A1:c"]) add("set", k, `v-${k}`);
add("set", "user:temp", "t", { ttl: 1000 });
add("set", "user:bytes", { $ssdb: "buffer", base64: "AAE=" });
for (let i = 0; i < 150; i++) add("set", `bulk:${String(i).padStart(3, "0")}`, i);
// scan
add("scan", {});
add("scan", { prefix: "user:" });
add("scan", { prefix: "user:", limit: 2 });
add("scan", { prefix: "user:", limit: 2, cursor: "s:user:10" });
add("scan", { prefix: "user:", limit: 2, cursor: "s:user:3" });
add("scan", { prefix: "user:", cursor: "" });
add("scan", { prefix: "nothing" });
add("scan", { prefix: "user:", cursor: "a" });
add("scan", { limit: 0 });
add("scan", { limit: 5001 });
add("scan", { limit: 1.5 });
add("scan", { prefix: "bulk:", limit: 5000 });
// streamScan
add("streamScan", { prefix: "user:", limit: 2 });
add("streamScan", { prefix: "u" });
add("streamScan", { prefix: "bulk:1", limit: 7, cursor: "s:bulk:140" });
// scanKeys
add("scanKeys", { count: 5 });
add("scanKeys", { count: 5, cursor: "0:YnVsazowMDQ" });
add("scanKeys", { match: "user:*" });
add("scanKeys", { match: "user:*", count: 2 });
add("scanKeys", { match: "nomatch*", count: 1 });
add("scanKeys", { match: "nomatch*", count: 1, cursor: "0:YnVsazowOTk" });
add("scanKeys", { type: "string", count: 3 });
add("scanKeys", { type: "hash" });
add("scanKeys", { type: "bogus" });
add("scanKeys", { count: 0 });
add("scanKeys", { count: 10001 });
add("scanKeys", { count: 2.5 });
add("scanKeys", { cursor: "x" });
add("scanKeys", { cursor: "10:abc" });
add("scanKeys", { cursor: "1:abc" });
add("scanKeys", { cursor: null, count: 2 });
add("scanKeys", { cursor: "0", count: 2 });
add("scanKeys", { count: 10000 });
// getAllKeysPage
add("getAllKeysPage", { limit: 3 });
add("getAllKeysPage", { limit: 3, cursor: "s:bulk:002" });
add("getAllKeysPage", { search: "USER" });
add("getAllKeysPage", { search: "%3a" });
add("getAllKeysPage", { search: "::1" });
add("getAllKeysPage", { type: "string", limit: 2 });
add("getAllKeysPage", { type: "hash" });
add("getAllKeysPage", { namespace: "srv" });
add("getAllKeysPage", { namespace: "::1" });
add("getAllKeysPage", { namespace: "all", limit: 2, cursor: "s:zeta" });
add("getAllKeysPage", { namespace: "Local", search: "app" });
add("getAllKeysPage", { limit: 0 });
add("getAllKeysPage", { limit: 501 });
add("getAllKeysPage", { cursor: 5 });
add("getAllKeysPage", { search: 5 });
add("getAllKeysPage", { type: null });
add("getAllKeysPage", { namespace: true });
add("getAllKeysPage", { cursor: null, limit: 1 });
add("getAllKeysPage", { cursor: "", search: "", type: "", namespace: "", limit: 1 });
add("getAllKeysPage", { limit: 500 });
add("getAllKeys");
steps.push({ clock: T0 + 1000 });
add("scan", { prefix: "user:" });
add("scanKeys", { match: "user:*" });
add("getAllKeysPage", { search: "temp" });
add("getAllKeys");

// hashes (step 5.13): one key per hash however many fields, cursors taken on a hash
for (const f of ["f1", "f2", "f3", "f4", "f5"]) add("hset", "hs:a", f, f);
add("hset", "hs:b", "x", 1);
add("hset", "hs:b", "y", 2);
add("hset", "hs:a;z", "x", 1);
add("hset", "hs:c", "gone", 1, { ttl: 500 });
add("set", "hs:a", "string too");
add("scanKeys", { match: "hs:*" });
add("scanKeys", { match: "hs:*", count: 1 });
add("scanKeys", { type: "hash", count: 1 });
add("getAllKeysPage", { search: "hs:" });
add("getAllKeysPage", { type: "hash", limit: 1 });
add("scan", { prefix: "hs:" });
add("scanKeys", { type: "hash", count: 1, cursor: "0:aHM6YQ" });
add("scanKeys", { type: "hash", count: 2, cursor: "0:aHM6YQ" });
add("getAllKeysPage", { type: "hash", limit: 2, cursor: "h:hs%3Aa:f1" });
steps.push({ clock: T0 + 1500 });
add("scanKeys", { type: "hash" });
add("getAllKeysPage", { type: "hash" });
add("getAllKeys");

runScript("core-scans", steps);
