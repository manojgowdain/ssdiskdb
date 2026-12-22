"use strict";
// One JSON object in and out per line. Use only disposable folders and the
// public data catalog. Administrative file operations are never dispatched.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { once } = require("node:events");
const { connect } = require("../../../legacy/node-0.x/dist/cjs/core/index.js");
const { DATA_OPERATIONS } = require("../../../legacy/node-0.x/dist/cjs/core/operation-catalog.js");
const { fromWire, toWire } = require("../../../legacy/node-0.x/dist/cjs/core/wire-json.js");
const catalog = new Set(DATA_OPERATIONS.map(o => o.name));
const epoch = 1700000000000;

async function main() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ssdb-diff-"));
  const realNow = Date.now;
  let clock = epoch;
  Date.now = () => clock;
  let db;
  try {
    db = await connect(path.join(folder, "db"), { ttl: { cleanupInterval: 1e9 } });
    const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of input) {
      let result;
      try {
        const { op, args = [], now = clock, random } = JSON.parse(line);
        if (!Number.isSafeInteger(now) || now < 0) throw new RangeError("Invalid clock");
        clock = now;
        if (op === "$dump") {
          const records = [];
          for await (const [key, value] of db.db.iterator({keyEncoding:"buffer",valueEncoding:"buffer"})) {
            records.push(key.toString("hex") + "\t" + value.toString("hex"));
          }
          result = { ok: records };
        } else if (op === "$catalog") {
          result = { ok: DATA_OPERATIONS.map(({name,exampleArgs}) => [name, exampleArgs]) };
        } else {
          if (!catalog.has(op)) throw new TypeError("Unknown data operation");
          if (!Array.isArray(args)) throw new TypeError("Expected an argument array");
          const previous = Math.random;
          try {
            if (op === "randomkey" && random !== undefined) {
              if (!(typeof random === "number" && random >= 0 && random < 1)) throw new RangeError("Invalid sample");
              Math.random = () => random;
            }
            result = { ok: toWire(await db[op](...args.map(fromWire))) };
          } finally {
            Math.random = previous;
          }
        }
      } catch (error) {
        result = { error: error.name + ": " + error.message };
      }
      if (!process.stdout.write(JSON.stringify(result) + "\n")) await once(process.stdout, "drain");
    }
  } finally {
    try { await db?.close(); }
    finally {
      Date.now = realNow;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
