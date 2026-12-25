#!/usr/bin/env node
// Release drill (step 14.8): one copy of a 0.5 data folder goes 0.5 -> 1.0 -> 0.5 -> 1.0, with
// the conformance suites after every switch. The original is only read.
//
//   node conformance/release-drill.mjs [<0.5 data folder>] [--server <ssdiskdb-server>]
//
// Without a folder it uses conformance/corpus/v0.5-full. CONFORMANCE_SUITES picks suites, as in
// run.mjs. After every switch each original record must still hold the same bytes. Stop the
// server that uses the folder first. Needs a built legacy/node-0.x and ssdiskdb-server.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const at = args.indexOf("--server");
const server = at < 0 ? [] : args.splice(at, 2).slice(1);
const source = resolve(args[0] ?? join(here, "corpus", "v0.5-full"));
if (!existsSync(join(source, "CURRENT"))) { console.error(`${source} holds no database`); process.exit(2); }

const work = mkdtempSync(join(tmpdir(), "ssdiskdb-drill-"));
const folder = join(work, "data");
const dump = () => new Map(execFileSync(process.execPath, [join(here, "corpus", "dump-corpus.cjs"), folder],
  { encoding: "utf8", maxBuffer: 2 ** 30 }).split("\n").filter(Boolean).map((line) => line.split("\t")));
const log = [];
let failed = false;
try {
  cpSync(source, folder, { recursive: true, filter: (path) => !path.endsWith("LOCK") });
  if (!existsSync(join(folder, "ssdiskdb-config.sqlite"))) {
    copyFileSync(join(here, "corpus", "sqlite", "v0.5-config.sqlite"), join(folder, "ssdiskdb-config.sqlite"));
  } else {
    // The two apps that run.mjs --rust connects as.
    const cli = join(here, "..", "legacy", "node-0.x", "dist", "cjs", "cli", "index.js");
    for (const [id, key] of [["app-a", "ssdb_corpus_app_a_0000000000000001"], ["::1", "ssdb_corpus_ipv6_000000000000000002"]]) {
      execFileSync(process.execPath, [cli, "server", "add", id, key, "--path", folder], { stdio: ["ignore", "ignore", "inherit"] });
    }
  }
  const original = dump();
  console.log(`drill: ${original.size} records from ${source}`);
  for (const [name, flags] of [["0.5", ["--local"]], ["1.0", ["--rust", ...server]], ["0.5", ["--local"]], ["1.0", ["--rust", ...server]]]) {
    console.log(`\n##### ${name} #####`);
    const suites = spawnSync(process.execPath, [join(here, "run.mjs"), ...flags, "--path", folder], { stdio: "inherit" }).status === 0;
    const now = dump();
    const lost = [...original].filter(([key, value]) => now.get(key) !== value).map(([key]) => Buffer.from(key, "hex").toString("latin1"));
    log.push(`${suites && !lost.length ? "PASS" : "FAIL"}  ${name}: conformance ${suites ? "green" : "FAILED"}, ` +
      `${original.size - lost.length} of ${original.size} original records unchanged${lost.length ? ` (first: ${lost.slice(0, 5).join(", ")})` : ""}`);
    if (!suites || lost.length) { failed = true; break; }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`\n=== release drill ===\n${log.join("\n")}`);
process.exit(failed ? 1 : 0);
