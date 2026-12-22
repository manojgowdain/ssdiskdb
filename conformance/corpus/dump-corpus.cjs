#!/usr/bin/env node
// Prints every LevelDB record of a corpus folder as `key-hex<TAB>value-hex`, one per line, sorted.
// Raw bytes only: no TTL sweep, no decoding. The Rust engine's dump must match this byte for byte.
//
//   node conformance/corpus/dump-corpus.cjs conformance/corpus/v0.5-basic > conformance/corpus/v0.5-basic.dump
//
// The folder is copied to a temporary folder first, so opening LevelDB never changes the corpus.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const sdk = path.resolve(__dirname, "..", "..", "legacy", "node-0.x");
const { Level } = require(require.resolve("level", { paths: [sdk] }));

/** The LevelDB folder inside a database folder (0.5 keeps it at the top level). */
function levelDir(folder) {
  if (fs.existsSync(path.join(folder, "CURRENT"))) return folder;
  throw new Error(`${folder} has no LevelDB CURRENT file`);
}

async function dump(folder) {
  const src = levelDir(path.resolve(folder));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssdiskdb-dump-"));
  try {
    for (const name of fs.readdirSync(src)) {
      const file = path.join(src, name);
      if (name !== "LOCK" && fs.statSync(file).isFile()) fs.copyFileSync(file, path.join(tmp, name));
    }
    const db = new Level(tmp, { keyEncoding: "buffer", valueEncoding: "buffer", createIfMissing: false });
    await db.open();
    const lines = [];
    try {
      for await (const [key, value] of db.iterator()) lines.push(`${key.toString("hex")}\t${value.toString("hex")}`);
    } finally {
      await db.close();
    }
    // LevelDB already yields bytewise order, which equals hex order; sort anyway so the contract
    // does not depend on the iterator.
    lines.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return lines.join("\n") + (lines.length ? "\n" : "");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const folder = process.argv[2];
if (!folder) {
  console.error("usage: dump-corpus.cjs <corpus-folder>");
  process.exit(2);
}
dump(folder).then((text) => process.stdout.write(text), (err) => {
  console.error(err.message);
  process.exit(1);
});
