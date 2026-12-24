#!/usr/bin/env bash
# Step 9.14 check: every test/cli/*.sh case and the ports of the 0.x
# tests/cli*.test.js cases, against the Go CLI, a throwaway Rust engine and the
# Go dashboard. Needs ssdiskdb, ssdiskdb-server and ssdiskdb-dashboard on PATH,
# plus curl and node.
#   bash cli/test-port.sh
set -u
cd "$(dirname "$0")/.."

WORK=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-port-XXXX")
WWORK=$(cygpath -m "$WORK" 2>/dev/null || echo "$WORK")
PORT=${SSDISKDB_TEST_PORT:-18971}
ADMIN=$((PORT + 2)) DASH=$((PORT - 1))
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; done; wait 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT

hex() { node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))'; }
METRICS=$(hex)
mkdir -p "$WORK/data" "$WORK/dashboard"
ssdiskdb-server start --path "$WWORK/data" --host 127.0.0.1 --port "$PORT" --grpc-port $((PORT + 1)) \
  --admin-port "$ADMIN" --metrics-token "$METRICS" >"$WORK/engine.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 60); do
  [ -s "$WORK/data/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null || { echo "engine did not start:"; cat "$WORK/engine.log"; exit 1; }

# Admin account (the password never leaves $WORK) and two server ids with their keys.
export SSDISKDB_ADMIN_USER=e2e-admin SSDISKDB_ADMIN_PASSWORD="pw-$(hex)"
printf '%s\n' "$SSDISKDB_ADMIN_PASSWORD" > "$WORK/admin-pw"
ssdiskdb-dashboard --host 127.0.0.1 --port "$DASH" --data-dir "$WWORK/dashboard" \
  --engine-config-db "$WWORK/data/ssdiskdb-config.sqlite" --engine-token-file "$WWORK/data/admin.token" \
  --engine-admin "127.0.0.1:$ADMIN" >"$WORK/dashboard.log" 2>&1 &
PIDS+=($!)
for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$DASH/healthz" >/dev/null 2>&1 && break; sleep 0.5; done
ssdiskdb credentials --username "$SSDISKDB_ADMIN_USER" --password-file "$WWORK/admin-pw" --dashboard-dir "$WWORK/dashboard" >/dev/null || exit 1

export SSDISKDB_TEST_ENV_SET=1 SSDISKDB_DATA_DIR="$WWORK/data" SSDISKDB_ADMIN_PORT="$ADMIN" SSDISKDB_PORT="$PORT"
export SSDISKDB_HTTP_URL="http://127.0.0.1:$PORT" SSDISKDB_DASHBOARD_URL="http://127.0.0.1:$DASH" SSDISKDB_METRICS_TOKEN="$METRICS"
export SSDISKDB_SERVER_ID=e2e-test SSDISKDB_API_KEY="ssdb_$(hex)" SSDISKDB_OTHER_SERVER_ID=e2e-other SSDISKDB_OTHER_API_KEY="ssdb_$(hex)"
ssdiskdb server add "$SSDISKDB_SERVER_ID" "$SSDISKDB_API_KEY" >/dev/null || exit 1
ssdiskdb server add "$SSDISKDB_OTHER_SERVER_ID" "$SSDISKDB_OTHER_API_KEY" >/dev/null || exit 1
# Keys the dashboard check looks for, in the e2e-test namespace.
for body in '["e2e:dash:str","v"]' ; do curl -fsS -u "$SSDISKDB_SERVER_ID:$SSDISKDB_API_KEY" "$SSDISKDB_HTTP_URL/v1/set" -d "$body" >/dev/null; done
curl -fsS -u "$SSDISKDB_SERVER_ID:$SSDISKDB_API_KEY" "$SSDISKDB_HTTP_URL/v1/zset" -d '["e2e:dash:zset","a",1]' >/dev/null

total_fail=0
for s in cli http dashboard-api; do
  echo "=== test/cli/$s.sh"
  bash "test/cli/$s.sh" || total_fail=$((total_fail + $?))
done

# ---- cli-cache.test.js: ssdiskdb start, with and without the cache ----
echo "=== ssdiskdb start (cli-cache.test.js)"
pass=0; fail=0
t() {
  local label=$1 want=$2 pat=$3; shift 4
  local o rc
  o=$("$@" 2>&1); rc=$?
  if [ "$rc" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$o"; }; then
    pass=$((pass+1)); echo "PASS $label"
  else
    fail=$((fail+1)); echo "FAIL $label  — exit $rc (want $want): $(echo "$o" | tr '\n' ' ' | cut -c1-240)"
  fi
}
# start_engine <name> <port> [start options...]: runs `ssdiskdb start` until the script ends.
start_engine() {
  local name=$1 p=$2; shift 2
  mkdir -p "$WORK/$name"
  ssdiskdb start --path "$WWORK/$name/data" --host 127.0.0.1 --port "$p" --grpc-port $((p + 1)) --admin-port $((p + 2)) "$@" \
    >"$WORK/$name/start.log" 2>&1 &
  PIDS+=($!)
  for _ in $(seq 1 60); do
    [ -s "$WORK/$name/data/admin.token" ] && curl -fsS "http://127.0.0.1:$p/health" >/dev/null 2>&1 && return 0
    sleep 0.5
  done
  echo "start $name failed:"; cat "$WORK/$name/start.log"; return 1
}
# cache_stats <port>: "<hits> <misses>" from the engine's info
cache_stats() {
  env -u SSDISKDB_DATA_DIR ssdiskdb info --json --admin "127.0.0.1:$(($1 + 2))" --token-file "$WORK/$2/data/admin.token" |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const f=(o,k)=>{if(o&&typeof o==="object"){if(k in o)return o[k];for(const v of Object.values(o)){const r=f(v,k);if(r!==undefined)return r}}};console.log(f(j,"cacheHits")??0,f(j,"cacheMisses")??0)})'
}
call() { env -u SSDISKDB_DATA_DIR ssdiskdb db call "$2" "$3" --yes --admin "127.0.0.1:$(($1 + 2))" --token-file "$WORK/$4/data/admin.token"; }

P1=$((PORT + 100)) P2=$((PORT + 110)) P3=$((PORT + 120)) P4=$((PORT + 130)) D1=$((PORT + 99))
start_engine cached "$P1" --cache 100 --dashboard-port "$D1" || exit 1
t "start runs the dashboard too"  0 'dashboard: ok'          -- ssdiskdb health --port "$P1" --dashboard-port "$D1"
t "start prints the dashboard"    0 "Dashboard: http://127.0.0.1:$D1" -- cat "$WORK/cached/start.log"
t "set hot"                       0 ''                       -- call "$P1" set '["hot","v"]' cached
for i in 1 2 3; do t "get hot $i" 0 '"v"' -- call "$P1" get '["hot"]' cached; done
t "--cache: reads hit the cache"  0 '^([2-9]|[1-9][0-9]+) '  -- cache_stats "$P1" cached
SSDISKDB_CACHE_ENTRIES=50 start_engine envcache "$P2" --no-dashboard || exit 1
t "SSDISKDB_CACHE_ENTRIES too"    0 ''                       -- call "$P2" set '["e","v"]' envcache
t "  get e"                       0 '"v"'                    -- call "$P2" get '["e"]' envcache
t "  get e again"                 0 '"v"'                    -- call "$P2" get '["e"]' envcache
t "  cache hit"                   0 '^[1-9][0-9]* '          -- cache_stats "$P2" envcache
start_engine nocache "$P3" --no-dashboard --cache 0 || exit 1
t "--cache 0: set"                0 ''                       -- call "$P3" set '["cold","v"]' nocache
t "--cache 0: get"                0 '"v"'                    -- call "$P3" get '["cold"]' nocache
t "--cache 0: no lookups"         0 '^0 0$'                  -- cache_stats "$P3" nocache
start_engine auto "$P4" --no-dashboard || exit 1
t "automatic cache: set"          0 ''                       -- call "$P4" set '["warm","v"]' auto
for i in 1 2; do t "automatic cache: get $i" 0 '"v"' -- call "$P4" get '["warm"]' auto; done
t "automatic cache: a hit"        0 '^[1-9][0-9]* '          -- cache_stats "$P4" auto
t "--no-dashboard: none started"  1 ''                       -- grep -q Dashboard: "$WORK/nocache/start.log"
for bad in -5 lots 1.5; do
  t "start refuses --cache $bad"  1 '--cache'                -- ssdiskdb start --path "$WWORK/bad" --port 0 --no-dashboard --cache "$bad"
done
mkdir -p "$WORK/lonely" && cp "$(command -v ssdiskdb)" "$WORK/lonely/"
t "start without an engine"       1 'cannot find ssdiskdb-server' -- env PATH=/nonexistent "$WORK/lonely/$(basename "$(command -v ssdiskdb)")" start --path "$WWORK/x" --no-dashboard
echo "start: $pass passed, $fail failed"
total_fail=$((total_fail + fail))

echo "cli port: $total_fail failed in total"
exit "$total_fail"
