#!/usr/bin/env bash
# Step 9.9 check: `ssdiskdb backups` (list, create, schedule, connect, upload, fetch,
# restore, delete, disconnect) with the Go CLI, a throwaway Rust engine and S3-compatible
# storage: SSDISKDB_TEST_S3=<endpoint> (with AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and
# the bucket in SSDISKDB_TEST_BUCKET, for example MinIO, SeaweedFS or AWS S3 itself; with
# SSDISKDB_TEST_S3_CREATE=1 the script creates the bucket and removes it, and what is in
# it, at the end; SSDISKDB_TEST_S3_REGION defaults to us-east-1), else the loopback
# fixture cli/s3-fixture.mjs (needs node). Needs ssdiskdb and ssdiskdb-server on PATH,
# and curl (7.75 or later for SSDISKDB_TEST_S3_CREATE).
#   bash cli/test-backups.sh
set -u
cd "$(dirname "$0")/.."

DATA=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-backups-XXXX")
PORT=${SSDISKDB_TEST_PORT:-19001}
ADMIN=${SSDISKDB_TEST_ADMIN_PORT:-19003}
LOG=$(mktemp "${TMPDIR:-/tmp}/ssdb-backups-log-XXXX")
ENGINE= FIXTURE= CREATED=
REGION=${SSDISKDB_TEST_S3_REGION:-us-east-1}
s3() { curl -sS --aws-sigv4 "aws:amz:$REGION:s3" --user "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY" "$@"; }
cleanup() {
  [ -n "$ENGINE" ] && { kill "$ENGINE" 2>/dev/null; wait "$ENGINE" 2>/dev/null; }
  [ -n "$FIXTURE" ] && kill "$FIXTURE" 2>/dev/null
  if [ -n "$CREATED" ]; then
    for key in $(s3 "$S3/$BUCKET?list-type=2" | grep -o '<Key>[^<]*</Key>' | sed 's/<[^>]*>//g'); do
      s3 -X DELETE "$S3/$BUCKET/$key" >/dev/null
    done
    s3 -X DELETE "$S3/$BUCKET" >/dev/null && echo "removed bucket $BUCKET"
  fi
  rm -rf "$DATA" "$LOG" "$LOG.s3"
}
trap cleanup EXIT

ssdiskdb-server start --path "$DATA" --host 127.0.0.1 --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" >"$LOG" 2>&1 &
ENGINE=$!
for _ in $(seq 1 60); do
  [ -s "$DATA/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  kill -0 "$ENGINE" 2>/dev/null || { echo "engine exited:"; cat "$LOG"; exit 1; }
  sleep 1
done
export SSDISKDB_DATA_DIR="$DATA" SSDISKDB_ADMIN_PORT="$ADMIN"

if [ -n "${SSDISKDB_TEST_S3:-}" ]; then
  S3=$SSDISKDB_TEST_S3; BUCKET=${SSDISKDB_TEST_BUCKET:-ssdiskdb-test}
  if [ "${SSDISKDB_TEST_S3_CREATE:-}" = 1 ]; then
    BUCKET=${SSDISKDB_TEST_BUCKET:-ssdiskdb-test-$$}
    code=$(s3 -o /dev/null -w '%{http_code}' -X PUT "$S3/$BUCKET")
    [ "$code" = 200 ] || { echo "could not create bucket $BUCKET: HTTP $code"; exit 1; }
    CREATED=1
  fi
  echo "storage: $S3 (bucket $BUCKET)"
else
  BUCKET=test-bucket
  node cli/s3-fixture.mjs "$BUCKET" >"$LOG.s3" 2>&1 &
  FIXTURE=$!
  for _ in $(seq 1 50); do grep -q '^port ' "$LOG.s3" 2>/dev/null && break; sleep 0.1; done
  S3="http://127.0.0.1:$(sed -n 's/^port //p' "$LOG.s3")"
  export AWS_ACCESS_KEY_ID=fixture-id AWS_SECRET_ACCESS_KEY=fixture-secret
  echo "storage: loopback fixture $S3"
fi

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

t "set a"                   0 ''                                   -- ssdiskdb db call set '["a",1]'
t "list: none yet"          0 'None yet\. Take one with: ssdiskdb backups create' -- ssdiskdb backups
t "schedule"                0 '^Backing up every 60 min, keeping 3, while the server runs\.$' -- ssdiskdb backups schedule --every 60 --keep 3
t "list shows schedule"     0 'Schedule: every 60 min, keeping 3\.' -- ssdiskdb backups list
t "schedule --off"          0 '^Scheduled backups are off\.$'      -- ssdiskdb backups schedule --off
t "schedule needs a number" 1 '--every needs a whole number'       -- ssdiskdb backups schedule --every soon
t "upload needs storage"    1 ''                                   -- ssdiskdb backups schedule --every 5 --upload

out=$(ssdiskdb backups create 2>&1); NAME=$(sed -n 's/^Backup \([^:]*\): .*/\1/p' <<<"$out")
t "create"                  0 '^Backup ssdiskdb-.*\.ssdbak: 1 records, '   -- echo "$out"
t "list shows it here"      0 "  $NAME .*  here$"                  -- ssdiskdb backups list

t "connect needs keys"      1 'set AWS_ACCESS_KEY_ID'              -- env -u AWS_ACCESS_KEY_ID ssdiskdb backups connect --endpoint "$S3" --region us-east-1 --bucket "$BUCKET"
t "connect needs --bucket"  1 '--bucket is required'               -- ssdiskdb backups connect --endpoint "$S3" --region us-east-1
t "R2 needs --endpoint"     1 '--endpoint is required for Cloudflare R2' -- ssdiskdb backups connect --region auto --bucket "$BUCKET"
t "bad addressing"          1 'addressing must be'                 -- ssdiskdb backups connect --endpoint "$S3" --region "$REGION" --bucket "$BUCKET" --addressing sideways
if [ -z "$FIXTURE" ]; then
  # Real storage checks signatures: a wrong secret fails the connection probe and nothing is saved.
  t "wrong secret refused"  1 'HTTP 403'                           -- env AWS_SECRET_ACCESS_KEY=wrong-secret ssdiskdb backups connect --endpoint "$S3" --region "$REGION" --bucket "$BUCKET"
  t "still not connected"   0 '^Backups in [^ ]+$'                 -- bash -c 'ssdiskdb backups list | head -1'
fi
t "connect"                 0 "^Connected to $BUCKET\. "           -- ssdiskdb backups connect --endpoint "$S3" --region "$REGION" --bucket "$BUCKET" --folder ssdb-cli-test --addressing path
# The object storage secret is stored encrypted (step 13.3): not in the file or its WAL.
t "secret not stored"       1 ''                                   -- bash -c 'cat "$DATA"/ssdiskdb-config.sqlite* | grep -aqF -- "$AWS_SECRET_ACCESS_KEY"'
t "secrets key file"        0 ''                                   -- test -s "$DATA/ssdiskdb-secrets.key"
t "list names the bucket"   0 "^Backups in .* and $BUCKET \("     -- ssdiskdb backups list
t "upload"                  0 "^Uploaded $NAME$"                   -- ssdiskdb backups upload "$NAME"
t "here + storage"          0 "  $NAME .*  here \+ storage$"      -- ssdiskdb backups list
t "delete needs --yes"      1 'for good\. Add --yes to confirm\.'  -- ssdiskdb backups delete "$NAME"
t "delete the local copy"   0 "^Deleted $NAME$"                    -- ssdiskdb backups delete "$NAME" --yes
t "only in storage"         0 "  $NAME .*  storage$"               -- ssdiskdb backups list
t "fetch"                   0 "^Fetched $NAME$"                    -- ssdiskdb backups fetch "$NAME"
t "back here"               0 "  $NAME .*  here \+ storage$"      -- ssdiskdb backups list

t "change a"                0 ''                                   -- ssdiskdb db call set '["a",2]'
t "restore needs --yes"     1 'This replaces all current data with' -- ssdiskdb backups restore "$NAME"
t "restore"                 0 '^Restored 1 records \(replace\)\. The data from before is in before-restore-' -- ssdiskdb backups restore "$NAME" --yes
t "a is 1 again"            0 '^1$'                                -- ssdiskdb db call get '["a"]'
t "safety backup listed"    0 '  before-restore-.*  here'          -- ssdiskdb backups list

t "delete the stored copy"  0 "^Deleted $NAME$"                    -- ssdiskdb backups delete "$NAME" --yes --remote
t "only here again"         0 "  $NAME .*  here$"                  -- ssdiskdb backups list
t "create --upload"         0 ', uploaded$'                        -- ssdiskdb backups create --upload
t "scheduled uploads"       0 'keeping 2'                          -- ssdiskdb backups schedule --every 5 --keep 2 --upload
t "list --json"             0 '"directory":'                       -- ssdiskdb backups list --json
t "disconnect"              0 '^Disconnected\. Backups already in the bucket stay there\.$' -- ssdiskdb backups disconnect
t "list without storage"    0 '^Backups in [^ ]+$'                 -- bash -c 'ssdiskdb backups list | head -1'

echo "cli backups: $pass passed, $fail failed"
exit "$fail"
