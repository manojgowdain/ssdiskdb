#!/usr/bin/env bash
# CLI e2e for ssdiskdb 0.5.0 against the background service. bash cli.sh
set -u
cd "$(dirname "$0")"
OUT=../results/cli.log; : > "$OUT"
TMP=$(mktemp -d "${TMPDIR:-/tmp}/ssdiskdb-cli-XXXX")
WTMP=$(cygpath -w "$TMP" 2>/dev/null || echo "$TMP")
pass=0; fail=0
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
t "--version"                  0 '^ssdiskdb 0\.5\.0'          -- ssdiskdb --version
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
t "backup"                     0 ''                            -- ssdiskdb backup "$WTMP\\b.ssdb"
t "verify"                     0 ''                            -- ssdiskdb verify "$WTMP\\b.ssdb"
t "verify corrupt file fails"  1 ''                            -- bash -c "head -c 200 '$TMP/b.ssdb' > '$TMP/bad.ssdb'; ssdiskdb verify '$WTMP\\bad.ssdb'"
t "export"                     0 ''                            -- ssdiskdb export "$WTMP\\e.jsonl"
t "export has the key"         0 "^[1-9]"                        -- grep -c "$K:a" "$TMP/e.jsonl"
t "import without --yes refused" 1 ''                          -- ssdiskdb import "$WTMP\\e.jsonl" --path "$WTMP\\imp"
t "import --yes into temp db"  0 ''                            -- ssdiskdb import "$WTMP\\e.jsonl" --yes --path "$WTMP\\imp"
t "imported db has the key"    0 '"n": *1|n: 1|\{"n":1\}'      -- ssdiskdb db call get "[\"$K:a\"]" --path "$WTMP\\imp"
t "server add (custom key)"    0 'e2e-cli-tmp'                 -- ssdiskdb server add e2e-cli-tmp ssdb_cli_custom_key_1234567890
t "server list shows it"       0 'e2e-cli-tmp'                 -- ssdiskdb server list
t "custom key works over HTTP" 0 '"result"'                    -- curl -sf -u e2e-cli-tmp:ssdb_cli_custom_key_1234567890 http://127.0.0.1:8971/v1/dbsize
t "server remove"              0 ''                            -- ssdiskdb server remove e2e-cli-tmp
t "removed key rejected (403)" 0 '^403$'                       -- curl -s -o /dev/null -w '%{http_code}' -u e2e-cli-tmp:ssdb_cli_custom_key_1234567890 http://127.0.0.1:8971/v1/dbsize
t "service status"             0 'is running'                  -- ssdiskdb service status
t "service url"                0 '^redis://'                   -- ssdiskdb service url
t "service logs --lines 5"     0 ''                            -- ssdiskdb service logs --lines 5
t "db call del --yes"          0 ''                            -- ssdiskdb db call del "[\"$K:a\"]" --yes
t "db call del hash --yes"     0 ''                            -- ssdiskdb db call del "[\"$K:h\"]" --yes
t "cleanup: scan empty"        0 ''                            -- bash -c "! ssdiskdb scan '$K:' | grep -q '$K:'"

rm -rf "$TMP"
echo "cli: $pass passed, $fail failed" | tee -a "$OUT"
exit $fail
