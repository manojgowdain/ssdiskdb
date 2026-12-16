#!/usr/bin/env node
// Writes core-sweep.json: passes of the TTL sweeper (TTLEngine.runCleanup) with a batch size
// of 3, as Node 0.5 does them (step 5.8). See run-script.cjs for the format.
//
//   node engine/crates/ssdb-core/tests/golden/make-core-sweep.cjs
"use strict";
const { T0, runScript } = require("./run-script.cjs");

const steps = [{ clock: T0 }];
// Seven keys expiring at T0+1000..T0+7000, and keys that must survive.
for (let i = 1; i <= 7; i++) steps.push({ op: "set", args: [`k${i}`, `v${i}`, { ttl: i * 1000 }] });
steps.push(
  { op: "set", args: ["forever", "no ttl"] },
  { op: "set", args: ["later", "x", { ttl: 100000 }] },
  // A stale index row: the TTL-less overwrite leaves ttl/<T0+2500>/s:stale behind.
  { op: "set", args: ["stale", "old", { ttl: 2500 }] },
  { op: "set", args: ["stale", "new, no ttl"] },
  // The expiry moved later: the old row must not delete the record.
  { op: "set", args: ["moved", "m", { ttl: 1500 }] },
  { op: "expire", args: ["moved", 50000] },
  { op: "sweep", args: [] },
  { clock: T0 + 3000 },
  { op: "sweep", args: [] }, // batch of 3: k1, moved's old row, k2
  { op: "records", args: [] },
  { op: "exists", args: ["k3"] },
  { op: "sweep", args: [] }, // k3, stale's row, then nothing due
  { op: "records", args: [] },
  { op: "get", args: ["stale"] },
  { op: "get", args: ["moved"] },
  { clock: T0 + 7000 },
  { op: "sweep", args: [] },
  { op: "records", args: [] },
  { op: "sweep", args: [] },
  { op: "sweep", args: [] },
  { op: "ttl", args: ["later"] },
  { op: "get", args: ["forever"] },
);

runScript("core-sweep", steps, { cleanupBatchSize: 3 });
