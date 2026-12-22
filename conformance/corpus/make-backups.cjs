#!/usr/bin/env node
// Writes the backup corpus from v0.5-full with the Node 0.5 CLI (legacy/node-0.x/dist), then verifies each file:
//
//   conformance/corpus/backups/v0.5-full.plain.ssdbak      SSDBBAK1, no compression
//   conformance/corpus/backups/v0.5-full.gzip.ssdbak       SSDBBAK1, gzip (the default)
//   conformance/corpus/backups/v0.5-full.encrypted.ssdbak  SSDBBAK1, gzip + AES-256-GCM (passphrase below)
//   conformance/corpus/backups/v0.5-full.jsonl             JSON Lines export
//
//   node conformance/corpus/make-backups.cjs [--force]
//
// The CLI runs on a temporary copy of v0.5-full, never on the corpus folder itself.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

/** Not a secret: the corpus is test data. Also written in conformance/corpus/README.md. */
const PASSPHRASE = "ssdiskdb-corpus-passphrase-v1";

const here = __dirname;
const cli = path.resolve(here, "..", "..", "legacy", "node-0.x", "dist", "cjs", "cli", "index.js");
const source = path.join(here, "v0.5-full");
const out = path.join(here, "backups");

function ssdiskdb(args, extraEnv = {}) {
  return execFileSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, SSDISKDB_BACKUP_PASSPHRASE: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function main() {
  if (!fs.existsSync(cli)) throw new Error("legacy/node-0.x/dist is missing: run `cd legacy/node-0.x && npm run build` first");
  if (!fs.existsSync(source)) throw new Error("v0.5-full is missing: run make-corpus.cjs full first");
  if (fs.existsSync(out)) {
    if (!process.argv.includes("--force")) throw new Error(`${out} exists; pass --force to rebuild it`);
    fs.rmSync(out, { recursive: true, force: true });
  }
  fs.mkdirSync(out);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssdiskdb-backups-"));
  const copy = path.join(tmp, "db");
  try {
    fs.cpSync(source, copy, { recursive: true });
    const file = (name) => path.join(out, name);
    ssdiskdb(["backup", file("v0.5-full.plain.ssdbak"), "--no-compress", "--path", copy]);
    ssdiskdb(["backup", file("v0.5-full.gzip.ssdbak"), "--path", copy]);
    ssdiskdb(["backup", file("v0.5-full.encrypted.ssdbak"), "--encrypt", "--path", copy], { SSDISKDB_BACKUP_PASSPHRASE: PASSPHRASE });
    ssdiskdb(["export", file("v0.5-full.jsonl"), "--path", copy]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  for (const name of fs.readdirSync(out).sort()) {
    const size = fs.statSync(path.join(out, name)).size;
    console.log(`wrote backups/${name} (${size} bytes)`);
  }
}

try {
  main();
} catch (err) {
  console.error(err.stderr ? String(err.stderr) : err.message);
  process.exit(1);
}
