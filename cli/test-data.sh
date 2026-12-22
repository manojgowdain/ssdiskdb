#!/usr/bin/env bash
# Step 9.6 check: the data part of test/cli/cli.sh against the Go CLI and a
# throwaway Rust engine. Needs ssdiskdb and ssdiskdb-server on PATH, and curl.
#   bash cli/test-data.sh
set -u
cd "$(dirname "$0")/.."

DATA=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-data-XXXX")
PORT=${SSDISKDB_TEST_PORT:-18971}
ADMIN=${SSDISKDB_TEST_ADMIN_PORT:-18973}
ssdiskdb-server start --path "$DATA" --host 127.0.0.1 --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" \
  >"$DATA.log" 2>&1 &
ENGINE=$!
trap 'kill "$ENGINE" 2>/dev/null; wait "$ENGINE" 2>/dev/null; rm -rf "$DATA" "$DATA.log"' EXIT
for _ in $(seq 1 60); do
  [ -s "$DATA/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  kill -0 "$ENGINE" 2>/dev/null || { echo "engine exited:"; cat "$DATA.log"; exit 1; }
  sleep 1
done
export SSDISKDB_DATA_DIR="$DATA" SSDISKDB_ADMIN_PORT="$ADMIN"

pass=0; fail=0
# Same helper as test/cli/cli.sh: t <label> <exit code> <grep -E pattern or ''> -- command...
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

# The data cases of test/cli/cli.sh, as written there: db, expire, ttl and persist.
K=e2e:cli
cases=$(tr -d '\r' < test/cli/cli.sh | grep -E '^t "(db |expire|ttl|persist|key still)')
[ "$(grep -c . <<<"$cases")" -ge 16 ] || { echo "expected at least 16 data cases in test/cli/cli.sh"; exit 1; }
eval "$cases"

echo "cli data: $pass passed, $fail failed"
exit "$fail"
