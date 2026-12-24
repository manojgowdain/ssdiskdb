#!/usr/bin/env bash
# Steps 14.16 to 14.18: setup, doctor and dashboard against a real engine and dashboard.
# Needs ssdiskdb, ssdiskdb-server and ssdiskdb-dashboard on PATH, and curl.
# The same commands over SSH and in a container: cli/test-context.sh --docker.
set -u
cd "$(dirname "$0")/.."
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-setup-XXXX")
PORT=${SSDISKDB_TEST_PORT:-18971}
ADMIN=$((PORT + 2)); DASH=$((PORT - 1))
export SSDISKDB_CONTEXTS_FILE="$WORK/contexts.json" SSDISKDB_DASHBOARD_DATA_DIR="$WORK/dashboard" SSDISKDB_DATA_DIR="$WORK/data" \
  SSDISKDB_ENGINE_ADMIN_ADDR="127.0.0.1:$ADMIN" SSDISKDB_DASHBOARD_PORT=$DASH SSDISKDB_PORT=$PORT
unset SSDISKDB_CONTEXT SSH_CONNECTION
ENGINE=; BOARD=
cleanup() {
  for p in $BOARD $ENGINE; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done
  rm -rf "${WORK:?}"
}
trap cleanup EXIT
pass=0; fail=0
# t <label> <exit code> <grep -E pattern> -- command...   (its output stays in $o)
t() {
  local label=$1 want=$2 pat=$3 rc; shift 4
  o=$("$@" 2>&1); rc=$?
  if [ "$rc" = "$want" ] && grep -qE -- "$pat" <<<"$o"; then pass=$((pass+1)); echo "PASS $label"
  else fail=$((fail+1)); echo "FAIL $label: exit $rc (want $want): $(tr '\n' ' ' <<<"$o" | cut -c1-400)"; fi
}
answers() { printf '%b' "$1" | ssdiskdb setup; }

t "doctor: no engine" 1 'PROBLEM +engine' -- ssdiskdb doctor
t "setup: no engine" 1 'ssdiskdb doctor' -- ssdiskdb setup --yes
ssdiskdb-server start --path "$WORK/data" --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" >"$WORK/log" 2>&1 & ENGINE=$!
for _ in $(seq 100); do ssdiskdb info >/dev/null 2>&1 && break; sleep 0.2; done
t "doctor: no dashboard" 0 'WARNING +dashboard +does not answer' -- ssdiskdb doctor
t "dashboard: not running" 1 'does not answer' -- ssdiskdb dashboard --no-browser
ssdiskdb-dashboard --port "$DASH" --data-dir "$WORK/dashboard" --engine-config-db "$WORK/data/ssdiskdb-config.sqlite" \
  --engine-token-file "$WORK/data/admin.token" --engine-admin "127.0.0.1:$ADMIN" >"$WORK/board" 2>&1 & BOARD=$!
for _ in $(seq 100); do curl -fsS "http://127.0.0.1:$DASH/healthz" >/dev/null 2>&1 && break; sleep 0.2; done
t "doctor: a new server" 0 '0 to fix' -- ssdiskdb doctor
t "setup: stopping halfway" 1 'nothing was changed' -- answers 'shop\n'
t "doctor: and nothing changed" 0 'none may connect yet' -- ssdiskdb doctor
t "setup" 0 'Checked: the address works' -- answers 'shop\nana\nyes\n'
address=$(grep -oE 'ssdiskdb://[^ ]+' <<<"$o"); password=$(sed -n 's/.*with password \([A-Z0-9]*\) .*/\1/p' <<<"$o")
t "sign in with the printed password" 0 '"role":"admin"' -- curl -fsS -H 'Content-Type: application/json' \
  -d "{\"username\":\"ana\",\"password\":\"$password\"}" "http://127.0.0.1:$DASH/api/login"
t "save the printed address" 0 'Saved shop' -- ssdiskdb context add shop "$address"
t "use it" 0 '^OK$' -- ssdiskdb set a b
t "doctor of a connection" 0 'the key works' -- ssdiskdb doctor
t "back to this computer" 0 'local' -- ssdiskdb context use local
t "doctor: all is well" 0 '7 ok, 0 to look at, 0 to fix' -- ssdiskdb doctor
t "doctor --json" 0 '"check": "backups"' -- ssdiskdb doctor --json
t "setup again keeps everything" 0 'already exists' -- ssdiskdb setup shop
t "another app" 0 'other may connect' -- ssdiskdb setup other --yes
t "the first key still works" 0 '^b$' -- ssdiskdb --context shop get a
t "dashboard: its address" 0 "^Dashboard: http://127.0.0.1:$DASH" -- ssdiskdb dashboard --no-browser
echo "cli setup: $pass passed, $fail failed"
exit "$fail"
