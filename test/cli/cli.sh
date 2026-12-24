#!/usr/bin/env bash
# CLI e2e for the SSDiskDB 1.0 CLI (Go) against a running engine. bash cli.sh
# By default it uses the background service. cli/test-port.sh starts a throwaway
# engine and sets SSDISKDB_DATA_DIR, SSDISKDB_ADMIN_PORT, SSDISKDB_PORT and
# SSDISKDB_HTTP_URL. The section after the 0.5 cases ports the 0.x
# tests/cli*.test.js cases (step 9.14). SSDISKDB_TEST_SERVICE=1 also runs the
# service status and logs cases (an installed service is needed).
set -u
cd "$(dirname "$0")"
mkdir -p ../results; OUT=../results/cli.log; : > "$OUT"
# Backup and export files are written by the engine: against an installed service set
# SSDISKDB_TEST_FILE_DIR to a folder the service can write and you can read
# (the service has a private /tmp and cannot see home folders).
TMP=$(mktemp -d "${SSDISKDB_TEST_FILE_DIR:-${TMPDIR:-/tmp}}/ssdiskdb-cli-XXXX")
[ -z "${SSDISKDB_TEST_FILE_DIR:-}" ] || chmod 777 "$TMP"
WTMP=$(cygpath -m "$TMP" 2>/dev/null || echo "$TMP")
HTTP=${SSDISKDB_HTTP_URL:-http://127.0.0.1:${SSDISKDB_PORT:-8971}}
pass=0; fail=0; skip=0
mask() { sed -E 's/(ssdb_)[0-9a-f]{8,}/\1<REDACTED>/g; s/(API Key: )[^ )]+/\1<REDACTED>/g; s/token=[A-Za-z0-9_-]+/token=<REDACTED>/g; s#(redis://[^:]*:)[^@]*@#\1<REDACTED>@#g'; }

# t <label> <expected exit code> <grep -E pattern or ''> -- command...
t() {
  local label=$1 want=$2 pat=$3; shift 4
  local o rc
  o=$("$@" 2>&1); rc=$?
  { echo "### $label  (\$ $(echo "$*" | mask))"; echo "$o" | mask | head -25; echo; } >> "$OUT"
  if [ "$rc" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$o"; }; then
    pass=$((pass+1)); echo "PASS $label"
  else
    fail=$((fail+1)); echo "FAIL $label  — exit $rc (want $want): $(echo "$o" | mask | tr '\n' ' ' | cut -c1-220)"
  fi
}

K=e2e:cli
t "--version"                  0 '^ssdiskdb [0-9]+\.[0-9]+\.[0-9]+' -- ssdiskdb --version
t "--help"                     0 'Usage:'                      -- ssdiskdb --help
t "db methods"                 0 'jsonset'                     -- ssdiskdb db methods
t "db methods --json"          0 '^\s*[\[{]'                   -- ssdiskdb db methods --json
t "db call set"                0 ''                            -- ssdiskdb db call set "[\"$K:a\",{\"n\":1}]"
t "db call get"                0 '"n": *1|n: 1|\{"n":1\}'      -- ssdiskdb db call get "[\"$K:a\"]"
t "db call hset"               0 ''                            -- ssdiskdb db call hset "[\"$K:h\",\"role\",\"admin\"]"
t "db call bad JSON -> error"  1 ''                            -- ssdiskdb db call set "not-json"
t "db call unknown method"     1 ''                            -- ssdiskdb db call gett "[]"
t "db call del without --yes refused" 1 'yes'                  -- ssdiskdb db call del "[\"$K:a\"]"
t "key still there"            0 '"n": *1|n: 1|\{"n":1\}'      -- ssdiskdb db call get "[\"$K:a\"]"
t "expire"                     0 ''                            -- ssdiskdb expire "$K:a" 60000
t "ttl after expire"           0 '^\s*(5[0-9]{4}|60000)\s*$'   -- ssdiskdb ttl "$K:a"
t "persist"                    0 ''                            -- ssdiskdb persist "$K:a"
t "ttl after persist = -1"     0 '^\s*-1\s*$'                  -- ssdiskdb ttl "$K:a"
t "ttl missing = -2"           0 '^\s*-2\s*$'                  -- ssdiskdb ttl "$K:none"
t "scan substring"             0 "$K:a"                        -- ssdiskdb scan "$K:"
t "scan --type hash (raw escaped key)" 0 "h:e2e%3Acli%3Ah:role"                        -- ssdiskdb scan "$K:" --type hash
t "info"                       0 ''                            -- ssdiskdb info
t "info --count-keys"          0 '[Kk]eys'                     -- ssdiskdb info --count-keys
t "usage --top 5"              0 ''                            -- ssdiskdb usage --top 5
t "health"                     0 '"status": *"ok"'             -- ssdiskdb health
t "check"                      0 ''                            -- ssdiskdb check
t "backup"                     0 ''                            -- ssdiskdb backup "$WTMP/b.ssdb"
t "verify"                     0 ''                            -- ssdiskdb verify "$WTMP/b.ssdb"
t "verify corrupt file fails"  1 ''                            -- bash -c "head -c 200 '$TMP/b.ssdb' > '$TMP/bad.ssdb'; ssdiskdb verify '$WTMP/bad.ssdb'"
t "export"                     0 ''                            -- ssdiskdb export "$WTMP/e.jsonl"
t "export has the key"         0 "^[1-9]"                        -- grep -c "$K:a" "$TMP/e.jsonl"
# 0.5 imported into a second folder; the 1.0 CLI imports into the running engine
# (the same records it exported, so nothing changes).
t "import without --yes refused" 1 ''                          -- ssdiskdb import "$WTMP/e.jsonl"
t "import --yes"               0 ''                            -- ssdiskdb import "$WTMP/e.jsonl" --yes
t "imported db has the key"    0 '"n": *1|n: 1|\{"n":1\}'      -- ssdiskdb db call get "[\"$K:a\"]"
t "server add (custom key)"    0 'e2e-cli-tmp'                 -- ssdiskdb server add e2e-cli-tmp ssdb_cli_custom_key_1234567890
t "server list shows it"       0 'e2e-cli-tmp'                 -- ssdiskdb server list
t "custom key works over HTTP" 0 '"result"'                    -- curl -sf -u e2e-cli-tmp:ssdb_cli_custom_key_1234567890 "$HTTP/v1/dbsize"
t "server remove"              0 ''                            -- ssdiskdb server remove e2e-cli-tmp
t "removed key rejected (403)" 0 '^403$'                       -- curl -s -o /dev/null -w '%{http_code}' -u e2e-cli-tmp:ssdb_cli_custom_key_1234567890 "$HTTP/v1/dbsize"
if [ "${SSDISKDB_TEST_SERVICE:-}" = 1 ]; then
  t "service status"           0 'running'                     -- ssdiskdb service status
  t "service logs"             0 ''                            -- ssdiskdb service logs
else
  skip=$((skip+2)); echo "SKIP service status, service logs (no installed service; set SSDISKDB_TEST_SERVICE=1)"
fi
t "service url"                0 '^Clients: +ssdiskdb://'      -- ssdiskdb service url
t "db call del --yes"          0 ''                            -- ssdiskdb db call del "[\"$K:a\"]" --yes
t "db call del hash --yes"     0 ''                            -- ssdiskdb db call del "[\"$K:h\"]" --yes
t "cleanup: scan empty"        0 ''                            -- bash -c "! ssdiskdb scan '$K:' | grep -q '$K:'"

# ---- Ports of the 0.x tests/cli*.test.js cases (step 9.14) ----
# cli.test.js
t "0.x --version from another folder" 0 '^ssdiskdb [0-9]'      -- bash -c "cd / && ssdiskdb --version"
t "0.x help"                   0 'Usage:'                      -- ssdiskdb help
t "0.x unknown command"        1 'Unknown command: not-a-command' -- ssdiskdb not-a-command
t "0.x db methods lists hset"  0 'hset'                        -- ssdiskdb db methods
t "0.x set session ttl"        0 ''                            -- ssdiskdb db call set '["e2e:session","alive",{"ttl":15000}]'
t "0.x ttl session"            0 '^[0-9]+$'                    -- ssdiskdb ttl e2e:session
t "0.x expire session"         0 '^true$'                      -- ssdiskdb expire e2e:session 20000
t "0.x persist session"        0 '^true$'                      -- ssdiskdb persist e2e:session
t "0.x get prints JSON"        0 '^"alive"$'                   -- ssdiskdb db call get '["e2e:session"]'
t "0.x del --yes prints 1"     0 '^1$'                         -- ssdiskdb db call del '["e2e:session"]' --yes
t "0.x del needs --yes"        1 'requires --yes'              -- ssdiskdb db call del '["e2e:session"]'
t "0.x server add app-a"       0 'app-a'                       -- ssdiskdb server add app-a ssdb_custom_key_abcdef1234
# 1.0 stores only a hash of each key (step 13.1), so even --show-keys has none to print.
t "0.x server list has app-a"  0 '^- app-a'                     -- ssdiskdb server list
t "0.x server list never prints the key" 1 ''                  -- bash -c "ssdiskdb server list | grep -q ssdb_custom_key_abcdef1234"
t "0.x server list --show-keys says why there is none" 0 'only a hash' -- ssdiskdb server list --show-keys
t "0.x --show-keys never prints the key" 1 ''                -- bash -c "ssdiskdb server list --show-keys | grep -q ssdb_custom_key_abcdef1234"
t "0.x server remove app-a"    0 ''                            -- ssdiskdb server remove app-a
t "0.x db call rateLimit"      0 '"?allowed"?: *true'          -- ssdiskdb db call rateLimit '["e2e:rl",{"limit":1,"period":1000}]'
# Every method the CLI lists is one the engine knows (destructive ones are
# refused by the CLI before they reach the engine, so they are not called).
t "0.x every listed method is known to the engine" 0 '^checked [1-9][0-9]* methods$' -- bash -c '
  n=0; bad=""
  for m in $(ssdiskdb db methods --json | node -e "let s=\"\";process.stdin.on(\"data\",d=>s+=d).on(\"end\",()=>{for(const o of JSON.parse(s))if(!o.requiresConfirmation)console.log(o.name)})"); do
    n=$((n+1)); out=$(ssdiskdb db call "$m" "[]" 2>&1)
    grep -qiE "unknown (method|operation)|no operation called" <<<"$out" && bad="$bad $m"
  done
  [ -z "$bad" ] || { echo "unknown to the engine:$bad"; exit 1; }; echo "checked $n methods"'
# cli-ttl.test.js
t "0.x ttl needs a key"        1 '[Uu]sage'                    -- ssdiskdb ttl
t "0.x expire needs an amount" 1 '[Uu]sage'                    -- ssdiskdb expire e2e:k
t "0.x set k"                  0 ''                            -- ssdiskdb db call set '["e2e:k","v"]'
t "0.x flags before the key"   0 '^true$'                      -- ssdiskdb expire --admin "127.0.0.1:${SSDISKDB_ADMIN_PORT:-8973}" e2e:k 60000
t "0.x ttl > 0"                0 '^[1-9][0-9]*$'               -- ssdiskdb ttl --admin "127.0.0.1:${SSDISKDB_ADMIN_PORT:-8973}" e2e:k
t "0.x persist with flags after" 0 '^true$'                    -- ssdiskdb persist e2e:k --admin "127.0.0.1:${SSDISKDB_ADMIN_PORT:-8973}"
t "0.x ttl -1 after persist"   0 '^-1$'                        -- ssdiskdb ttl e2e:k
t "0.x expire bad amount"      1 'milliseconds'                -- ssdiskdb expire e2e:k soon
if [ -n "${SSDISKDB_DATA_DIR:-}" ]; then
  # 0.x ran these against a remote server; the 1.0 CLI names the engine with --admin and --token-file.
  t "0.x ttl with an explicit engine" 0 '^-1$'                 -- env -u SSDISKDB_DATA_DIR ssdiskdb ttl e2e:k --admin "127.0.0.1:${SSDISKDB_ADMIN_PORT:-8973}" --token-file "$SSDISKDB_DATA_DIR/admin.token"
  t "0.x wrong token refused"  1 ''                            -- bash -c "echo wrong > '$TMP/token'; env -u SSDISKDB_DATA_DIR ssdiskdb ttl e2e:k --admin 127.0.0.1:${SSDISKDB_ADMIN_PORT:-8973} --token-file '$WTMP/token'"
fi
t "0.x del k"                  0 ''                            -- ssdiskdb db call del '["e2e:k"]' --yes
# cli-maintenance.test.js (the backup, restore and readonly cases are in cli/test-backup.sh and cli/test-maintenance.sh)
t "0.x /health is public"      0 '^200$'                       -- curl -s -o /dev/null -w '%{http_code}' "$HTTP/health"
t "0.x /metrics needs a token" 0 '^401$'                       -- curl -s -o /dev/null -w '%{http_code}' "$HTTP/metrics"
t "0.x /metrics wrong token"   0 '^401$'                       -- curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: Bearer wrong' "$HTTP/metrics"
if [ -n "${SSDISKDB_METRICS_TOKEN:-}" ]; then
  t "0.x /metrics with the token" 0 'ssdiskdb_'                -- curl -sf -H "Authorization: Bearer $SSDISKDB_METRICS_TOKEN" "$HTTP/metrics"
fi

rm -rf "$TMP"
echo "cli: $pass passed, $fail failed, $skip skipped" | tee -a "$OUT"
exit $fail
