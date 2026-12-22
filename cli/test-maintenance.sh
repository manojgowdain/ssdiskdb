#!/usr/bin/env bash
# Step 9.7 check: the maintenance parts of legacy/node-0.x/tests/cli-maintenance.test.js
# (tests 1 and 2: info, usage, check, compact, readonly, repair) against the Go CLI and
# a throwaway Rust engine. The backup, restore, export, import and scan parts are step 9.8.
# Needs ssdiskdb and ssdiskdb-server on PATH, and curl.
#   bash cli/test-maintenance.sh
set -u
cd "$(dirname "$0")/.."

DATA=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-maint-XXXX")
PORT=${SSDISKDB_TEST_PORT:-18981}
ADMIN=${SSDISKDB_TEST_ADMIN_PORT:-18983}
ENGINE=
start_engine() {
  ssdiskdb-server start --path "$DATA" --host 127.0.0.1 --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" \
    >>"$DATA.log" 2>&1 &
  ENGINE=$!
  for _ in $(seq 1 60); do
    [ -s "$DATA/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && return 0
    kill -0 "$ENGINE" 2>/dev/null || { echo "engine exited:"; cat "$DATA.log"; exit 1; }
    sleep 1
  done
  echo "engine did not start:"; cat "$DATA.log"; exit 1
}
stop_engine() {
  kill "$ENGINE" 2>/dev/null; wait "$ENGINE" 2>/dev/null; ENGINE=
}
trap 'stop_engine; rm -rf "$DATA" "$DATA.log"' EXIT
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

# Test 1: a database with two keys.
t "set a"                 0 ''                          -- ssdiskdb db call set '["a",1]'
t "zset z"                0 ''                          -- ssdiskdb db call zset '["z","m",2]'
t "info --count-keys"     0 '"keys": 2'                 -- ssdiskdb info --count-keys --path "$DATA"
t "info --json"           0 '^\{'                       -- ssdiskdb info --path "$DATA"
t "usage"                 0 '^Storage used by '         -- ssdiskdb usage --path "$DATA"
t "usage types"           0 'zset +1'                   -- ssdiskdb usage --path "$DATA"
t "usage --json"          0 '"logicalBytes"'            -- ssdiskdb usage --json --top 1 --path "$DATA"
t "check"                 0 '"ok": true'                -- ssdiskdb check --path "$DATA"
t "check --repair"        0 '"ok": true'                -- ssdiskdb check --repair --path "$DATA"
t "compact"               0 '^Compaction finished\.$'   -- ssdiskdb compact --path "$DATA"
t "compact --json"        0 '"compacted": true'         -- ssdiskdb compact --json --path "$DATA"

# Test 2: the running server.
t "set k v"               0 ''                          -- ssdiskdb db call set '["k","v"]'
t "readonly on"           0 '^Read-only mode on\.$'     -- ssdiskdb readonly on --path "$DATA"
t "write refused"         1 'READONLY|read-only'        -- ssdiskdb db call set '["k","w"]'
t "read still works"      0 '"v"'                       -- ssdiskdb db call get '["k"]'
t "readonly off"          0 '^Read-only mode off\.$'    -- ssdiskdb readonly off --path "$DATA"
t "write works again"     0 ''                          -- ssdiskdb db call set '["k","w"]'
t "readonly needs on|off" 1 'Usage: ssdiskdb readonly'  -- ssdiskdb readonly maybe --path "$DATA"
t "repair refuses a running database" 1 'stop the server' -- ssdiskdb repair --path "$DATA"

# repair on the stopped folder, then the data is still there.
stop_engine
t "repair offline"        0 "^LevelDB repair finished for .+ssdb-maint-.+\. Run 'ssdiskdb check --repair'" -- ssdiskdb repair --path "$DATA"
t "repair needs --path"   1 'Usage: ssdiskdb repair --path' -- env -u SSDISKDB_DATA_DIR ssdiskdb repair
start_engine
t "check after repair"    0 '"ok": true'                -- ssdiskdb check --repair --path "$DATA"
t "keys after repair"     0 '"keys": 3'                 -- ssdiskdb info --count-keys --path "$DATA"
t "value after repair"    0 '"w"'                       -- ssdiskdb db call get '["k"]'

echo "cli maintenance: $pass passed, $fail failed"
exit "$fail"
