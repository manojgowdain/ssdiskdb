#!/usr/bin/env bash
# Rollback gate (step 4.10): a 0.5 folder that the Rust engine has written must still work
# with Node 0.5, so going back from 1.0 to 0.5 is always possible.
#
#   conformance/rollback-gate.sh
#
# 1. Copy conformance/corpus/v0.5-full to a temporary folder.
# 2. Rust (ssdb-compat write-rollback-keys) writes 1,000 records and closes the folder.
# 3. conformance/rollback-check.cjs: every original record is byte-identical, the new ones are
#    in 0.5's format, and Node 0.5 opens the folder and reads them.
# 4. The 2.1 conformance suites (node, shared) run against a Node 0.5 server on that folder.
#
# Needs: cargo (and CMake, for the LevelDB build), Node, and a built sdk (cd legacy/node-0.x && npm run build).
# Exit code 0 when every part passes.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
count=1000
corpus="$root/conformance/corpus/v0.5-full"

if [ ! -f "$root/legacy/node-0.x/dist/cjs/core/index.js" ]; then
  echo "rollback-gate: legacy/node-0.x/dist is missing: run 'cd legacy/node-0.x && npm run build' first" >&2
  exit 2
fi

echo "== build ssdb-compat"
cargo build --quiet --manifest-path "$root/engine/Cargo.toml" -p ssdb-compat
bin="$root/engine/target/debug/ssdb-compat"
[ -x "$bin" ] || bin="$bin.exe"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/ssdiskdb-rollback-XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
folder="$tmp/db"
mkdir "$folder"
# Copy the files only (not a LevelDB LOCK, which the corpus does not carry anyway).
cp "$corpus"/* "$folder"/

echo "== Rust writes $count records into a copy of v0.5-full"
"$bin" write-rollback-keys "$folder" "$count"

echo "== Node 0.5 checks the folder"
node "$root/conformance/rollback-check.cjs" "$folder" "$count" "$corpus.dump"

echo "== 2.1 suites against Node 0.5 on the same folder"
CONFORMANCE_SUITES="${CONFORMANCE_SUITES:-node,shared}" node "$root/conformance/run.mjs" --local --path "$folder"

echo "rollback-gate: PASS"
