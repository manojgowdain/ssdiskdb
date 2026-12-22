#!/usr/bin/env bash
# Dashboard HTTP API check: signs in with the admin from ../.env (never printed) and reads each page's API.
# SSDISKDB_TEST_ENV_SET=1 takes the settings from the environment instead; SSDISKDB_DASHBOARD_URL
# names the dashboard (0.5 served it on 8971; the 1.0 dashboard listens on 8970).
set -u; cd "$(dirname "$0")"; [ "${SSDISKDB_TEST_ENV_SET:-}" = 1 ] || { set -a; . ../.env; set +a; }
J=$(mktemp); B=${SSDISKDB_DASHBOARD_URL:-http://127.0.0.1:8971}; trap 'rm -f "$J"' EXIT
mkdir -p ../results; out=../results/dashboard-api.log; : > "$out"; pass=0; fail=0
chk() { local label=$1 want=$2 pat=$3; shift 3; local r c b; r=$(curl -s -b "$J" -c "$J" -w $'\n%{http_code}' "$@"); c=${r##*$'\n'}; b=${r%$'\n'*}
  if [ "$c" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$b"; }; then pass=$((pass+1)); echo "PASS $label" | tee -a "$out"; else fail=$((fail+1)); echo "FAIL $label — $c: ${b:0:200}" | tee -a "$out"; fi; }
chk "unauthenticated /api/overview -> 401" 401 '' "$B/api/overview"
chk "wrong password -> 401"                401 '' -H 'Content-Type: application/json' -d '{"username":"e2e-admin","password":"wrong-password"}' "$B/api/login"
chk "login"                                200 '' -H 'Content-Type: application/json' -d "$(node -e 'console.log(JSON.stringify({username:process.env.SSDISKDB_ADMIN_USER,password:process.env.SSDISKDB_ADMIN_PASSWORD}))')" "$B/api/login"
chk "session"                              200 "$SSDISKDB_ADMIN_USER" "$B/api/session"
chk "overview"                             200 '' "$B/api/overview"
chk "keys namespace=e2e-test shows seeded keys" 200 'e2e:dash' "$B/api/keys?namespace=e2e-test&limit=50"
chk "keys search e2e:dash"                 200 'e2e:dash:zset' "$B/api/keys?namespace=all&search=e2e:dash&limit=50"
chk "connection (Connect page)"            200 '' "$B/api/connection"
chk "storage"                              200 '' "$B/api/storage"
chk "backups"                              200 '' "$B/api/backups"
chk "servers (Allowed servers) lists e2e-test" 200 'e2e-test' "$B/api/servers"
chk "stats"                                200 '' "$B/api/stats"
chk "logout"                               200 '' -X POST "$B/api/logout"
chk "after logout -> 401"                  401 '' "$B/api/overview"
echo "dashboard-api: $pass passed, $fail failed" | tee -a "$out"
exit $fail
