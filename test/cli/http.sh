#!/usr/bin/env bash
# Plain HTTP /v1 tests with curl. bash http.sh  (reads ../.env unless SSDISKDB_TEST_ENV_SET=1;
# SSDISKDB_HTTP_URL names the engine, default http://127.0.0.1:8971)
set -u
cd "$(dirname "$0")"
[ "${SSDISKDB_TEST_ENV_SET:-}" = 1 ] || { set -a; . ../.env; set +a; }
B=${SSDISKDB_HTTP_URL:-http://127.0.0.1:8971}/v1
A=(-u "$SSDISKDB_SERVER_ID:$SSDISKDB_API_KEY")
P=e2e:curl
pass=0; fail=0; mkdir -p ../results; out=../results/http.log; : > "$out"

# check <label> <expected status> <grep -E pattern for body or ''> <curl args...>
check() {
  local label=$1 want=$2 pat=$3; shift 3
  local body code
  body=$(curl -s -w $'\n%{http_code}' "$@"); code=${body##*$'\n'}; body=${body%$'\n'*}
  if [ "$code" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$body"; }; then
    pass=$((pass+1)); echo "PASS $label" | tee -a "$out"
  else
    fail=$((fail+1)); echo "FAIL $label  — status $code (want $want), body: ${body:0:200}" | tee -a "$out"
  fi
}

check "GET /v1 lists operations (no auth)"   200 '"set"'            "$B"
check "GET /v1/openapi.json (no auth)"       200 '"openapi": *"3\.1' "$B/openapi.json"
check "POST set (Basic auth)"                200 '"result": *1'      "${A[@]}" "$B/set" -d "[\"$P:user:1\", {\"name\": \"Asha\"}]"
check "GET get/<key>"                        200 '"Asha"'            "${A[@]}" "$B/get/$P:user:1"
check "Bearer + X-Server-Id"                 200 '"Asha"'            -H "Authorization: Bearer $SSDISKDB_API_KEY" -H "X-Server-Id: $SSDISKDB_SERVER_ID" "$B/get/$P:user:1"
check "GET ?args= (mget)"                    200 '\["?.*Asha.*null'  "${A[@]}" -G "$B/mget" --data-urlencode "args=[[\"$P:user:1\",\"$P:none\"]]"
check "POST set with ttl option"             200 '"result": *1'      "${A[@]}" "$B/set" -d "[\"$P:t\", \"v\", {\"ttl\": 60000}]"
check "GET ttl"                              200 '"result": *(5[0-9]{4}|60000)' "${A[@]}" "$B/ttl/$P:t"
check "POST zset x2"                         200 ''                  "${A[@]}" "$B/zset" -d "[\"$P:scores\", \"asha\", 10]"
check "POST zset"                            200 ''                  "${A[@]}" "$B/zset" -d "[\"$P:scores\", \"lin\", 20]"
check "GET zrevrange ?withScores=true (doc example)" 200 '"member": *"lin"' "${A[@]}" "$B/zrevrange/$P:scores/0/9?withScores=true"
check "PUT /v1/kv text + ttl"                200 ''                  "${A[@]}" -X PUT "$B/kv/$P:kv?ttl=60000" -H 'Content-Type: text/plain' --data-binary 'plain text'
check "GET /v1/kv any type"                  200 '"type": *"string"' "${A[@]}" "$B/kv/$P:kv"
check "GET /v1/kv of a zset"                 200 '"type": *"zset"'   "${A[@]}" "$B/kv/$P:scores"
check "PUT /v1/kv bytes"                     200 ''                  "${A[@]}" -X PUT "$B/kv/$P:bin" -H 'Content-Type: application/octet-stream' --data-binary $'\x01\x02\x03'
ct=$(curl -s -o /dev/null -w '%{content_type}' "${A[@]}" "$B/kv/$P:bin")
[ "${ct%%;*}" = application/octet-stream ] && { pass=$((pass+1)); echo "PASS kv bytes come back as octet-stream" | tee -a "$out"; } || { fail=$((fail+1)); echo "FAIL kv bytes content-type: $ct" | tee -a "$out"; }
check "atomic"                               200 '"ok": *true'       "${A[@]}" "$B/atomic" -d "[{\"operations\":[{\"type\":\"incr\",\"key\":\"$P:n\",\"by\":2}]}]"
check "missing key -> null, 200"             200 '"result": *null'   "${A[@]}" "$B/get/$P:nope"
check "400 incr on non-integer"              400 '"error"'           "${A[@]}" "$B/incr" -d "[\"$P:t\"]"
check "401 no key"                           401 ''                  "$B/get/$P:user:1"
check "403 wrong key"                        403 ''                  -u "$SSDISKDB_SERVER_ID:wrong" "$B/get/$P:user:1"
check "403 other server id with my key"      403 ''                  -u "$SSDISKDB_OTHER_SERVER_ID:$SSDISKDB_API_KEY" "$B/get/$P:user:1"
check "404 unknown op (doc message)"         404 'no operation called gett' "${A[@]}" "$B/gett/x"
check "404 kv missing"                       404 ''                  "${A[@]}" "$B/kv/$P:nope"
check "405 GET on a write op"                405 ''                  "${A[@]}" "$B/set/$P:x/1"
check "other server id cannot see key"       200 '"result": *null'   -u "$SSDISKDB_OTHER_SERVER_ID:$SSDISKDB_OTHER_API_KEY" "$B/get/$P:user:1"
for k in user:1 t scores kv bin n; do curl -s -o /dev/null "${A[@]}" -X DELETE "$B/kv/$P:$k"; done
check "cleanup: keys e2e:curl:* empty"       200 '"result": *\[\]'   "${A[@]}" "$B/keys/$P:*"

echo "http: $pass passed, $fail failed" | tee -a "$out"
exit $fail
