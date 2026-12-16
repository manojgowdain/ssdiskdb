// Shared by the make-core-*.cjs generators: runs a script of Core calls on a fresh Node 0.5
// database with a controlled clock, and writes <name>.json = { steps, results, records }.
//
// Steps are {clock: ms} (sets Date.now) or {op, args} with args in the $ssdb wire form;
// {op: "sweep"} runs one pass of the TTL sweeper (TTLEngine.runCleanup), {op: "records"}
// lists every stored key.
// Results are JSON.stringify(toWire(result)), or {error: "<Error name>: <message>"}.
// Records are every record of the folder afterwards, as key-hex TAB value-hex lines.
"use strict";
const { dist } = require("./sdk-dir.cjs");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "../../../../..");
const { connect } = require(dist("core/index.js"));
const { toWire, fromWire } = require(dist("core/wire-json.js"));

exports.T0 = 1700000000000;

exports.runScript = async function runScript(name, steps, ttlOptions = {}) {
  let now = steps[0]?.clock ?? exports.T0;
  const realNow = Date.now;
  Date.now = () => now;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ssdb-golden-core-"));
  const folder = path.join(dir, "db");
  // The background sweeper never fires on its own; the op "sweep" runs one pass of it.
  const db = await connect(folder, { ttl: { cleanupInterval: 1e9, ...ttlOptions } });
  const results = [];
  for (const step of steps) {
    if (step.clock !== undefined) { now = step.clock; results.push(null); continue; }
    try {
      let value;
      if (step.op === "sweep") value = await db.ttlEngine.runCleanup();
      else if (step.op === "records") { value = []; for await (const k of db.db.keys()) value.push(String(k)); }
      else value = await db[step.op](...step.args.map(fromWire));
      // streamScan is an async generator: its result is every entry it yields.
      if (value && typeof value[Symbol.asyncIterator] === "function") {
        const all = [];
        for await (const entry of value) all.push(entry);
        value = all;
      }
      results.push(JSON.stringify(toWire(value)));
    } catch (e) {
      results.push({ error: `${e.name}: ${e.message}` });
    }
  }
  // Every record, as key-hex TAB value-hex in LevelDB (bytewise) order, the format of
  // conformance/corpus/dump-corpus.cjs, read through the open database.
  const records = [];
  for await (const [k, v] of db.db.iterator({ keyEncoding: "buffer", valueEncoding: "buffer" })) {
    records.push(`${Buffer.from(k).toString("hex")}\t${Buffer.from(v).toString("hex")}`);
  }
  await db.close();
  Date.now = realNow;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.writeFileSync(path.join(__dirname, `${name}.json`), JSON.stringify({ ttlOptions, steps, results, records }, null, 1) + "\n");
  console.log(`${name}: ${steps.length} steps, ${records.length} records`);
};
