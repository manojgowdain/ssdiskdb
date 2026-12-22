#!/usr/bin/env bash
# Steps 9.11 and 9.12 check: `ssdiskdb migrate commands|redis|verify` with the Go CLI,
# a real Redis (SSDISKDB_TEST_REDIS, for example a redis:7.4-alpine container; it is
# flushed) and throwaway Rust engines: the scenarios of
# legacy/node-0.x/tests/redis-migration.test.js. The edge cases that need a scripted
# server (transient LOADING errors) are Go tests in cli/internal/migrate.
# Needs ssdiskdb, ssdiskdb-server, node and curl.
#   SSDISKDB_TEST_REDIS=redis://127.0.0.1:16379 bash cli/test-migrate.sh
set -u
cd "$(dirname "$0")/.."
REDIS=${SSDISKDB_TEST_REDIS:?set SSDISKDB_TEST_REDIS=redis://host:port (a disposable Redis; it is flushed)}

WORK=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-migrate-XXXX")
DATA=$WORK/data DATA2=$WORK/data2
PORT=${SSDISKDB_TEST_PORT:-19021}
PIDS=()
cleanup() { for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done; rm -rf "$WORK"; }
trap cleanup EXIT

# engine <data dir> <http port> [extra flags]: starts a throwaway engine
engine() {
  local dir=$1 port=$2; shift 2
  mkdir -p "$dir"
  ssdiskdb-server start --path "$dir" --host 127.0.0.1 --port "$port" --grpc-port $((port + 1)) --admin-port $((port + 2)) "$@" >"$dir.log" 2>&1 &
  PIDS+=($!)
  for _ in $(seq 1 60); do
    [ -s "$dir/admin.token" ] && curl -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "engine did not start:"; cat "$dir.log"; exit 1
}
engine "$DATA" "$PORT"
engine "$DATA2" $((PORT + 10)) --resp-port $((PORT + 15))
export SSDISKDB_DATA_DIR="$DATA" SSDISKDB_ADMIN_PORT=$((PORT + 2))
RESP2="redis://127.0.0.1:$((PORT + 15))"

redis() { node cli/redis-cmd.mjs "$REDIS"; }
pass=0; fail=0
# t <label> <exit code> <grep -E pattern or ''> -- command...   (as in test/cli/cli.sh)
t() {
  local label=$1 want=$2 pat=$3; shift 4
  local o rc
  o=$("$@" 2>&1); rc=$?
  if [ "$rc" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$o"; }; then
    pass=$((pass+1)); echo "PASS $label"
  else
    fail=$((fail+1)); echo "FAIL $label  — exit $rc (want $want): $(echo "$o" | tr '\n' ' ' | cut -c1-260)"
  fi
}
db() { ssdiskdb db call "$@"; }

# The keyspace of redisLikeSource() in redis-migration.test.js, in a real Redis.
redis >/dev/null <<'EOF'
["FLUSHALL"]
["CONFIG","RESETSTAT"]
["SET","str","hello"]
["SET","bin",{"hex":"00ff1080"}]
["SET","expiring","soon","PX","600000"]
["HSET","hash","a","1","b","two"]
["RPUSH","list","x","y","x"]
["SADD","set","m1","m2"]
["ZADD","zset","1.5","low","9","high"]
["EXPIRE","zset","3600"]
["XADD","events","*","e","1"]
["XGROUP","CREATE","events","workers","0"]
EOF

# 9.11: command analysis and the scanner
t "commands lists SET"        0 '^  ok +SET +3 calls$'               -- ssdiskdb migrate commands --source "$REDIS"
t "commands flags XGROUP"     0 '^  UNSUPPORTED +XGROUP +1 calls$'   -- ssdiskdb migrate commands --source "$REDIS"
t "commands summary"          0 '^1 command\(s\) are not implemented' -- ssdiskdb migrate commands --source "$REDIS"
t "commands --json"           0 '"unsupported": \[|"command": "XGROUP"' -- ssdiskdb migrate commands --source "$REDIS" --json
t "source from environment"   0 'XGROUP'                             -- env SSDISKDB_MIGRATE_SOURCE="$REDIS" ssdiskdb migrate commands
t "needs a source"            1 '--source redis://host:6379 is required' -- ssdiskdb migrate commands
t "unreachable source"        1 'cannot connect to'                  -- ssdiskdb migrate commands --source redis://127.0.0.1:1
t "dry run classifies all"    0 'would migrate 7 \{"hash":1,"list":1,"set":1,"string":3,"zset":1\}.*unsupported 1' -- ssdiskdb migrate redis --source "$REDIS" --dry-run
t "dry run names the stream"  0 '^  unsupported: events \(stream\)$' -- ssdiskdb migrate redis --source "$REDIS" --dry-run
t "dry run writes nothing"    0 '^0$'                                -- db dbsize '[]'
t "progress on stderr only"   0 '^  scanned 8, migratable 7'         -- bash -c 'ssdiskdb migrate redis --source "$0" --dry-run 2>&1 >/dev/null' "$REDIS"

# 9.12: migrate into the engine with TTLs and binary values, then verify
t "migrate --verify --report" 0 '^Verification: OK - source keys 8, target keys 7, checked 7, matched 7$' -- ssdiskdb migrate redis --source "$REDIS" --verify --report "$WORK/report.json"
t "report file"               0 '"migrated": 7'                      -- cat "$WORK/report.json"
t "report has verification"   0 '"ok": true'                         -- cat "$WORK/report.json"
t "string"                    0 '^"hello"$'                          -- db get '["str"]'
t "binary value"              0 '"base64": "AP8QgA=="'               -- db get '["bin"]'
t "ttl kept"                  0 '^(59[0-9]|600)[0-9]{3}$'            -- db pttl '["expiring"]'
t "hash"                      0 '"b": "two"'                         -- db hgetall '["hash"]'
t "list order"                0 '^\[ *"x", *"y", *"x" *\]$'          -- bash -c 'ssdiskdb db call lrange "[\"list\",0,-1]" | tr -d "\n "'
t "set"                       0 '"m2"'                               -- db smembers '["set"]'
t "zset scores"               0 '"score": 1.5'                       -- db zrange '["zset",0,-1,{"withScores":true}]'
t "zset ttl kept"             0 '^3[45][0-9]{5}$'                    -- db pttl '["zset"]'

# verification finds missing keys, changed values and lost TTLs
db del '["list"]' --yes >/dev/null; db hset '["hash","b","changed"]' >/dev/null
db persist '["expiring"]' >/dev/null; db zset '["zset","high",10]' >/dev/null
t "verify finds differences"  1 'DIFFERENCES FOUND'                  -- ssdiskdb migrate verify --source "$REDIS"
t "missing list"              1 '^  missing: list$'                  -- ssdiskdb migrate verify --source "$REDIS"
t "changed hash"              1 '^  differs: hash: field b differs$' -- ssdiskdb migrate verify --source "$REDIS"
t "changed zset"              1 '^  differs: zset: member high score differs$' -- ssdiskdb migrate verify --source "$REDIS"
t "lost ttl"                  1 '^  ttl: expiring: [0-9]+ -> -1 ms$' -- ssdiskdb migrate verify --source "$REDIS"
t "verify --json counts"      1 '"valueMismatch": 2'                 -- ssdiskdb migrate verify --source "$REDIS" --json

# conflict policies
db set '["str","already here"]' >/dev/null
t "skip keeps existing"       0 'skipped \(already in target\) 6'    -- ssdiskdb migrate redis --source "$REDIS"
t "existing value kept"       0 '^"already here"$'                   -- db get '["str"]'
t "overwrite"                 0 'migrated 7 '                        -- ssdiskdb migrate redis --source "$REDIS" --on-conflict overwrite --verify
t "overwrite replaced"        0 '^"hello"$'                          -- db get '["str"]'
t "overwrite does not append" 0 '^\[ *"x", *"y", *"x" *\]$'          -- bash -c 'ssdiskdb db call lrange "[\"list\",0,-1]" | tr -d "\n "'
t "fail aborts"               1 'aborted: a key already existed'     -- ssdiskdb migrate redis --source "$REDIS" --on-conflict fail
t "bad policy"                1 '--on-conflict must be skip, overwrite or fail' -- ssdiskdb migrate redis --source "$REDIS" --on-conflict merge
t "match only"                0 'scanned 1 \| migrated 1 '           -- ssdiskdb migrate redis --source "$REDIS" --match 'li*' --on-conflict overwrite

# into another engine through its RESP listener
t "resp target --verify"      0 'Verification: OK'                   -- ssdiskdb migrate redis --source "$REDIS" --target "$RESP2" --verify
t "resp target binary"        0 '"base64": "AP8QgA=="'               -- ssdiskdb db call get '["bin"]' --path "$DATA2" --admin 127.0.0.1:$((PORT + 12))
t "resp target verify"        0 'Verification: OK'                   -- ssdiskdb migrate verify --source "$REDIS" --target "$RESP2"

# edge cases real Redis produces: infinite scores, binary keys and fields
redis >/dev/null <<'EOF'
["FLUSHALL"]
["ZADD","edge:inf","+inf","a"]
["SET",{"hex":"c328"},"v"]
["HSET","edge:hash",{"hex":"ff"},"v"]
["SET","edge:ok","fine"]
EOF
t "edge cases fail per key"   1 'migrated 1 .*failed 3'              -- ssdiskdb migrate redis --source "$REDIS"
t "infinite score"            1 'failed: edge:inf zset: sorted-set score inf is not finite' -- ssdiskdb migrate redis --source "$REDIS" --on-conflict overwrite
t "binary key"                1 'failed: base64:wyg= string: binary \(non UTF-8\) key'   -- ssdiskdb migrate redis --source "$REDIS" --on-conflict overwrite
t "binary field"              1 'failed: edge:hash hash: binary \(non UTF-8\) hash field' -- ssdiskdb migrate redis --source "$REDIS" --on-conflict overwrite

echo "cli migrate: $pass passed, $fail failed"
exit "$fail"
