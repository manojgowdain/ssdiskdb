#!/usr/bin/env bash
# Step 9.8 check: backup -> verify -> restore round-trip with the Go CLI and a throwaway
# Rust engine, plus export/import and scan (the file parts of
# legacy/node-0.x/tests/cli-maintenance.test.js test 1) and the offline restore.
# Needs ssdiskdb and ssdiskdb-server on PATH, curl and dd.
#   bash cli/test-backup.sh
set -u
cd "$(dirname "$0")/.."

DATA=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-backup-XXXX")
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-files-XXXX")
PORT=${SSDISKDB_TEST_PORT:-18991}
ADMIN=${SSDISKDB_TEST_ADMIN_PORT:-18993}
ENGINE=
start_engine() {
  ssdiskdb-server start --path "$DATA" --host 127.0.0.1 --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" \
    >>"$WORK/engine.log" 2>&1 &
  ENGINE=$!
  for _ in $(seq 1 60); do
    [ -s "$DATA/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && return 0
    kill -0 "$ENGINE" 2>/dev/null || { echo "engine exited:"; cat "$WORK/engine.log"; exit 1; }
    sleep 1
  done
  echo "engine did not start:"; cat "$WORK/engine.log"; exit 1
}
stop_engine() { kill "$ENGINE" 2>/dev/null; wait "$ENGINE" 2>/dev/null; ENGINE=; }
trap 'stop_engine; rm -rf "$DATA" "$WORK"' EXIT
start_engine
export SSDISKDB_DATA_DIR="$DATA" SSDISKDB_ADMIN_PORT="$ADMIN"

pass=0; fail=0
# t <label> <exit code> <grep -E pattern or ''> -- command...   (as in test/cli/cli.sh)
t() {
  local label=$1 want=$2 pat=$3; shift 4
  local o rc
  o=$("$@" 2>&1); rc=$?
  if [ "$rc" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$o"; }; then
    pass=$((pass+1)); echo "PASS $label"
  else
    fail=$((fail+1)); echo "FAIL $label  — exit $rc (want $want): $(echo "$o" | tr '\n' ' ' | cut -c1-220)"
  fi
}
PASS_ENV=(env SSDISKDB_BACKUP_PASSPHRASE="a long passphrase")
NO_PASS=(env -u SSDISKDB_BACKUP_PASSPHRASE)

t "set a"                    0 ''                               -- ssdiskdb db call set '["a",1]'
t "zset z"                   0 ''                               -- ssdiskdb db call zset '["z","m",2]'

# backup -> verify
t "encrypted backup --json"  0 '"encrypted": true'              -- "${PASS_ENV[@]}" ssdiskdb backup "$WORK/b.ssdbak" --encrypt --json
t "--encrypt needs a passphrase" 1 'needs a passphrase'         -- "${NO_PASS[@]}" ssdiskdb backup "$WORK/c.ssdbak" --encrypt
t "verify (content)"         0 'content verified'               -- "${PASS_ENV[@]}" ssdiskdb verify "$WORK/b.ssdbak"
t "verify (checksum only)"   0 'checksum only'                  -- "${NO_PASS[@]}" ssdiskdb verify "$WORK/b.ssdbak"
t "plain backup"             0 '^Backup written: .*\(2 records, [0-9]+ bytes, gzip\)$' -- ssdiskdb backup "$WORK/plain.ssdbak"
cp "$WORK/plain.ssdbak" "$WORK/bad.ssdbak"
printf 'XXXXXXXX' | dd of="$WORK/bad.ssdbak" bs=1 seek=200 conv=notrunc 2>/dev/null
t "verify a damaged file"    1 '^FAILED: '                      -- ssdiskdb verify "$WORK/bad.ssdbak"

# change the data, then restore
t "overwrite a"              0 ''                               -- ssdiskdb db call set '["a",99]'
t "add extra"                0 ''                               -- ssdiskdb db call set '["extra",1]'
t "restore needs --yes"      1 '--yes'                          -- "${PASS_ENV[@]}" ssdiskdb restore "$WORK/b.ssdbak"
t "restore"                  0 '^Restored 2 records from .* \(replace; 0 already expired\)\.$' -- "${PASS_ENV[@]}" ssdiskdb restore "$WORK/b.ssdbak" --yes
t "a is back"                0 '^1$'                            -- ssdiskdb db call get '["a"]'
t "extra is gone"            0 '^false$'                        -- ssdiskdb db call exists '["extra"]'
t "zset is back"             0 '^2$'                            -- ssdiskdb db call zscore '["z","m"]'
t "merge restore keeps keys" 0 '\(merge; '                      -- bash -c 'ssdiskdb db call set "[\"kept\",1]" >/dev/null && ssdiskdb restore "$0" --yes --merge' "$WORK/plain.ssdbak"
t "kept survives merge"      0 '^true$'                         -- ssdiskdb db call exists '["kept"]'
t "delete kept"              0 ''                               -- ssdiskdb db call del '["kept"]' --yes

# export, import, scan
t "export"                   0 '^Exported 2 records to '        -- ssdiskdb export "$WORK/out.jsonl"
t "two lines exported"       0 '^2$'                            -- bash -c 'grep -c . "$0"' "$WORK/out.jsonl"
t "import needs --yes"       1 '--yes'                          -- ssdiskdb import "$WORK/out.jsonl"
t "import"                   0 '^Imported 2 records from .*\(0 already expired\)\.$' -- ssdiskdb import "$WORK/out.jsonl" --yes
t "info --count-keys"        0 '"keys": 2'                      -- ssdiskdb info --count-keys --path "$DATA"
t "scan"                     0 's:a'                            -- ssdiskdb scan --path "$DATA"
t "scan ends"                0 '^-- end$'                       -- ssdiskdb scan --path "$DATA"
t "scan pages"               0 "^-- more: --cursor '"           -- ssdiskdb scan --limit 1 --path "$DATA"
t "scan --json"              0 '"entries": \['                  -- ssdiskdb scan --json --path "$DATA"

# offline restore into the stopped folder
t "change a before stopping" 0 ''                               -- ssdiskdb db call set '["a",5]'
stop_engine
t "offline restore"          0 'engine stopped: restored offline' -- "${PASS_ENV[@]}" ssdiskdb restore "$WORK/b.ssdbak" --yes --path "$DATA"
start_engine
t "a after offline restore"  0 '^1$'                            -- ssdiskdb db call get '["a"]'

echo "cli backup files: $pass passed, $fail failed"
exit "$fail"
