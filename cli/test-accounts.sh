#!/usr/bin/env bash
# Step 9.10 check: the account parts of legacy/node-0.x/tests/cli.test.js with the Go CLI.
# `credentials` and `subaccount` write dashboard.sqlite, and a real dashboard then signs
# those accounts in; `server` goes through a throwaway Rust engine.
# Needs ssdiskdb, ssdiskdb-server and ssdiskdb-dashboard on PATH, and curl.
#   bash cli/test-accounts.sh
set -u
cd "$(dirname "$0")/.."

DATA=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-accounts-XXXX")
DASH=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-dash-XXXX")
WORK=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-accwork-XXXX")
PORT=${SSDISKDB_TEST_PORT:-19011}
ADMIN=${SSDISKDB_TEST_ADMIN_PORT:-19013}
DPORT=${SSDISKDB_TEST_DASHBOARD_PORT:-19014}
ENGINE= DASHBOARD=
cleanup() {
  for p in $DASHBOARD $ENGINE; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done
  rm -rf "$DATA" "$DASH" "$WORK"
}
trap cleanup EXIT

ssdiskdb-server start --path "$DATA" --host 127.0.0.1 --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" >"$WORK/engine.log" 2>&1 &
ENGINE=$!
for _ in $(seq 1 60); do
  [ -s "$DATA/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  kill -0 "$ENGINE" 2>/dev/null || { echo "engine exited:"; cat "$WORK/engine.log"; exit 1; }
  sleep 1
done
ssdiskdb-dashboard --host 127.0.0.1 --port "$DPORT" --data-dir "$DASH" --engine-admin "127.0.0.1:$ADMIN" \
  --engine-token-file "$DATA/admin.token" --engine-config-db "$DATA/ssdiskdb-config.sqlite" >"$WORK/dashboard.log" 2>&1 &
DASHBOARD=$!
for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$DPORT/healthz" >/dev/null 2>&1 && break
  kill -0 "$DASHBOARD" 2>/dev/null || { echo "dashboard exited:"; cat "$WORK/dashboard.log"; exit 1; }
  sleep 1
done
export SSDISKDB_DATA_DIR="$DATA" SSDISKDB_ADMIN_PORT="$ADMIN" SSDISKDB_DASHBOARD_DATA_DIR="$DASH"

pass=0; fail=0
# t <label> <exit code> <grep -E pattern or ''> -- command...   (as in test/cli/cli.sh)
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
# login <user> <password>: prints the dashboard's /api/session answer for that sign-in
login() {
  local jar="$WORK/jar-$1-$2"
  rm -f "$jar"
  curl -s -c "$jar" -o /dev/null -w '%{http_code}\n' -H 'Content-Type: application/json' \
    --data "{\"username\":\"$1\",\"password\":\"$2\"}" "http://127.0.0.1:$DPORT/api/login"
  curl -s -b "$jar" "http://127.0.0.1:$DPORT/api/session"; echo
}
printf 'a-long-secret\n' >"$WORK/admin-pw"

# credentials
t "sub-account before admin" 1 'no admin account exists'          -- bash -c 'echo x | ssdiskdb subaccount create --username dev --password dev-password'
t "credentials need both"    1 'both --username and --password'   -- ssdiskdb credentials --username admin
t "short password"           1 'at least 8 characters'            -- ssdiskdb credentials --username admin --password short
t "credentials created"      0 '^Admin account created\.$'        -- ssdiskdb credentials --username admin --password wrong-for-now
t "credentials updated"      0 '^Admin account updated\.$'        -- ssdiskdb credentials --username admin --password-file "$WORK/admin-pw"
t "dashboard signs in admin" 0 '"role": ?"admin"'                 -- login admin a-long-secret
t "old password refused"     0 '^401$'                            -- login admin wrong-for-now
t "no dashboard.sqlite"      1 'no dashboard.sqlite in'           -- ssdiskdb credentials --username admin --password a-long-secret --dashboard-dir "$WORK"

# sub-accounts
t "wrong admin password"     1 'invalid admin password'           -- bash -c 'echo nope | ssdiskdb subaccount create --username dev --password dev-password'
t "bad role"                 1 'invalid role'                     -- bash -c 'echo a-long-secret | ssdiskdb subaccount create --username dev --password dev-password --role boss'
t "create junior (stdin)"    0 'Successfully created sub-account: dev \(junior\)' -- bash -c 'echo a-long-secret | ssdiskdb subaccount create --username dev --password dev-password'
t "create senior (file)"     0 'Successfully created sub-account: lead \(senior\)' -- ssdiskdb subaccount create --username lead --password lead-password --role senior --admin-password-file "$WORK/admin-pw"
t "list"                     0 '^- dev  \(Role: junior\)$'        -- ssdiskdb subaccount list
t "list shows senior"        0 '^- lead  \(Role: senior\)$'       -- ssdiskdb subaccount list
t "dashboard signs in junior" 0 '"role": ?"junior"'               -- login dev dev-password
t "dashboard signs in senior" 0 '"role": ?"senior"'               -- login lead lead-password
t "admin name taken"         1 'already used by a sub-account'    -- ssdiskdb credentials --username dev --password a-long-secret
t "remove"                   0 '^Successfully removed sub-account: dev$' -- ssdiskdb subaccount remove dev --admin-password-file "$WORK/admin-pw"
t "removed cannot sign in"   0 '^401$'                            -- login dev dev-password
t "remove unknown"           1 'not found'                        -- ssdiskdb subaccount remove dev --admin-password-file "$WORK/admin-pw"

# servers (engine)
t "server list empty"        0 'Allowed Remote Servers'           -- ssdiskdb server list
t "deny-all note"            0 'deny-all'                         -- ssdiskdb server list
t "server add custom key"    0 '^Used API Key: ssdb_custom_key_abcdef1234$' -- ssdiskdb server add app-a ssdb_custom_key_abcdef1234
# A new engine folder stores only hashes of the keys (schema v2, step 13.1).
t "list hides keys"          0 '^- app-a  \(API Key: ••••1234\)$' -- ssdiskdb server list
t "list never prints key"    1 ''                                 -- bash -c 'ssdiskdb server list | grep -q ssdb_custom_key_abcdef1234'
t "keys are hashed"          0 'only a hash'                      -- ssdiskdb server list --show-keys
t "--show-keys cannot show"  1 ''                                 -- bash -c 'ssdiskdb server list --show-keys | grep -q ssdb_custom_key_abcdef1234'
t "server add generated key" 0 '^Used API Key: ssdb_[0-9a-f]{32}$' -- ssdiskdb server add 10.0.0.5
t "short custom key"         1 'at least 8 characters'            -- ssdiskdb server add app-b short
hs() { curl -s -o /dev/null -w "%{http_code}\n" -H "x-api-key: $1" -H "x-server-id: app-a" "http://127.0.0.1:$PORT/api/handshake"; }
t "app key works"            0 "^200$"                            -- hs ssdb_custom_key_abcdef1234
t "wrong key refused"        0 "^40[13]$"                         -- hs ssdb_wrong_key_0000000000
t "block"                    0 '^Server app-a is now blocked\.$'  -- ssdiskdb server block app-a
t "blocked in list"          0 'app-a .*\[blocked\]'              -- ssdiskdb server list
t "blocked key refused"      0 "^40[13]$"                         -- hs ssdb_custom_key_abcdef1234
t "unblock"                  0 '^Server app-a is now allowed\.$'  -- ssdiskdb server block app-a
# scopes (step 13.2)
v1() { curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Authorization: Bearer ssdb_custom_key_abcdef1234" -H "X-Server-Id: app-a" -H "Content-Type: application/json" -d "$2" "http://127.0.0.1:$PORT/v1/$1"; }
t "scopes read-only"         0 '^Access for app-a: permissions: read; keys: cache:\*$' -- ssdiskdb server scopes app-a --permissions read --keys 'cache:*'
t "scopes in list"           0 'app-a .*\[permissions: read; keys: cache:\*\]' -- ssdiskdb server list
t "scoped read allowed"      0 '^200$'                            -- v1 get '["cache:a"]'
t "scoped write refused"     0 '^403$'                            -- v1 set '["cache:a","x"]'
t "other key refused"        0 '^403$'                            -- v1 get '["secret"]'
t "scopes need a flag"       1 'give --full'                      -- ssdiskdb server scopes app-a
t "scopes full"              0 '^Access for app-a: full access$'  -- ssdiskdb server scopes app-a --full
t "write allowed again"      0 '^200$'                            -- v1 set '["cache:a","x"]'
# per-key request limits (step 13.4)
t "rate limit"               0 'at most 2 requests per 1m0s \(burst 2\)$' -- ssdiskdb server scopes app-a --rate 2/1m
t "first request"            0 '^200$'                            -- v1 get '["cache:a"]'
t "second request"           0 '^200$'                            -- v1 get '["cache:a"]'
t "over the limit"           0 '^429$'                            -- v1 get '["cache:a"]'
t "limit removed"            0 'full access$'                     -- ssdiskdb server scopes app-a --full
t "after removal"            0 '^200$'                            -- v1 get '["cache:a"]'
t "reissue"                  0 '^New API key for app-a: ssdb_[0-9a-f]{32}$' -- ssdiskdb server reissue app-a
t "old key gone"             1 ''                                 -- bash -c 'ssdiskdb server list --show-keys | grep -q ssdb_custom_key_abcdef1234'
t "dashboard sees servers"   0 '10\.0\.0\.5'                       -- curl -s -b "$WORK/jar-admin-a-long-secret" "http://127.0.0.1:$DPORT/api/servers"
t "remove server"            0 '^Successfully removed server: app-a$' -- ssdiskdb server remove app-a
t "remove unknown server"    1 'not found'                        -- ssdiskdb server remove app-a
t "engine down"              1 'is the engine running'            -- ssdiskdb server list --admin 127.0.0.1:1

echo "cli accounts: $pass passed, $fail failed"
exit "$fail"
