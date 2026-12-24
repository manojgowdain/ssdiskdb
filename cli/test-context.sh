#!/usr/bin/env bash
# Steps 14.12 and 14.13: contexts of the CLI, against real servers. Needs ssdiskdb and
# ssdiskdb-server on PATH, and curl.
#   bash cli/test-context.sh                  contexts with a connection address
#   bash cli/test-context.sh --docker <image> also --docker and --ssh, in a container of that
#                                             image with an SSH server; SSDB_LINUX_CLI is the
#                                             Linux ssdiskdb to put in it
set -u
cd "$(dirname "$0")/.."

WORK=$(mktemp -d "${TMPDIR:-/tmp}/ssdb-context-XXXX")
PORT=${SSDISKDB_TEST_PORT:-18971}
ADMIN=${SSDISKDB_TEST_ADMIN_PORT:-18973}
BOX=ssdb-context-test-$$
export SSDISKDB_CONTEXTS_FILE="$WORK/contexts.json"
unset SSDISKDB_CONTEXT SSDISKDB_DATA_DIR
ENGINE=; MODE=${1:-}
cleanup() {
  [ -z "$ENGINE" ] || { kill "$ENGINE" 2>/dev/null; wait "$ENGINE" 2>/dev/null; }
  [ "$MODE" != --docker ] || docker rm -fv "$BOX" >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

pass=0; fail=0
# t <label> <exit code> <grep -E pattern or ''> -- command...
t() {
  local label=$1 want=$2 pat=$3; shift 4
  local o rc
  o=$("$@" 2>&1); rc=$?
  if [ "$rc" = "$want" ] && { [ -z "$pat" ] || grep -qE -- "$pat" <<<"$o"; }; then
    pass=$((pass+1)); echo "PASS $label"
  else
    fail=$((fail+1)); echo "FAIL $label: exit $rc (want $want): $(echo "$o" | tr '\n' ' ' | cut -c1-300)"
  fi
}

ssdiskdb-server start --path "$WORK/data" --port "$PORT" --grpc-port $((PORT + 1)) --admin-port "$ADMIN" >"$WORK/log" 2>&1 &
ENGINE=$!
for _ in $(seq 1 60); do
  [ -s "$WORK/data/admin.token" ] && curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  kill -0 "$ENGINE" 2>/dev/null || { echo "engine exited:"; cat "$WORK/log"; exit 1; }
  sleep 0.5
done
KEY=context-test-key-0123456789
local_engine=(--path "$WORK/data" --admin "127.0.0.1:$ADMIN")
t "allow an app" 0 'shop' -- ssdiskdb server add shop "$KEY" "${local_engine[@]}"
t "allow a read-only app" 0 '' -- ssdiskdb server add reader "$KEY-2" "${local_engine[@]}"
t "limit it" 0 '' -- ssdiskdb server scopes reader --permissions read "${local_engine[@]}"

t "add by gRPC address" 0 'used from now on' -- ssdiskdb context add shop "ssdiskdb://$KEY@127.0.0.1:$((PORT + 1))/shop"
t "add by HTTP address, from standard input" 0 'Saved web' -- bash -c "echo 'ssdiskdb+http://$KEY@127.0.0.1:$PORT/shop' | ssdiskdb context add web -"
t "list hides the key" 0 '\* shop +ssdiskdb://\*\*\*@' -- ssdiskdb context list
t "set" 0 '^OK$' -- ssdiskdb set greeting "hello world"
t "get" 0 '^hello world$' -- ssdiskdb get greeting
t "get over HTTP" 0 '^hello world$' -- ssdiskdb --context web get greeting
t "set JSON with a time to live" 0 '^OK$' -- ssdiskdb set user:1 '{"n":1}' --json --ttl 10m
t "get JSON" 0 '"n": 1' -- ssdiskdb get user:1
t "ttl" 0 '^(5[0-9]{5}|600000)$' -- ssdiskdb ttl user:1
t "db call" 0 '^2$' -- ssdiskdb db call incrby '["n",2]'
t "db call needs --yes" 1 'requires --yes' -- ssdiskdb db call del '["n"]'
t "the app's own namespace" 1 'no key "greeting"' -- ssdiskdb get greeting "${local_engine[@]}"
t "del" 0 '^2$' -- ssdiskdb del greeting user:1 --yes
t "missing" 1 'no key' -- ssdiskdb get greeting
t "admin commands are refused" 1 'has only an API key' -- ssdiskdb server list
t "a wrong key is refused" 1 '.' -- bash -c "ssdiskdb context add bad ssdiskdb://wrong@127.0.0.1:$((PORT + 1))/shop && ssdiskdb --context bad get x"
t "scopes hold" 1 '.' -- bash -c "ssdiskdb context add reader ssdiskdb://$KEY-2@127.0.0.1:$((PORT + 1))/reader && ssdiskdb --context reader set x y"

if [ "${1:-}" = --docker ]; then
  # A server as an owner would have it: SSDiskDB in the image, a login by key.
  ssh-keygen -q -t ed25519 -N '' -f "$WORK/id" </dev/null
  docker run -d --name "$BOX" -p 127.0.0.1::8970 "$2" >/dev/null || exit 1
  docker cp -q "$SSDB_LINUX_CLI" "$BOX:/usr/local/bin/ssdiskdb"
  docker cp -q "$WORK/id.pub" "$BOX:/tmp/id.pub"
  MSYS_NO_PATHCONV=1 docker exec -u 0 "$BOX" sh -c 'chmod 755 /usr/local/bin/ssdiskdb && apt-get update -qq && apt-get install -y -qq openssh-server sudo >/dev/null 2>&1 &&
    useradd -m -s /bin/sh deploy && install -d -o deploy -m 700 /home/deploy/.ssh && install -o deploy -m 600 /tmp/id.pub /home/deploy/.ssh/authorized_keys &&
    echo "deploy ALL=(ALL) NOPASSWD: /usr/local/bin/ssdiskdb" >/etc/sudoers.d/deploy &&
    echo "Defaults env_keep += \"SSDISKDB_DATA_DIR SSDISKDB_DASHBOARD_DATA_DIR\"" >>/etc/sudoers.d/deploy &&
    echo "SetEnv SSDISKDB_DATA_DIR=/data/ssdb-local-db" >>/etc/ssh/sshd_config && mkdir -p /run/sshd && /usr/sbin/sshd' || { echo "FAIL cannot prepare the container"; exit 1; }
  for _ in $(seq 1 60); do MSYS_NO_PATHCONV=1 docker exec "$BOX" docker-entrypoint.sh healthcheck && break; sleep 0.5; done
  # Its own address: a port published on 127.0.0.1 is not reachable inside Docker Desktop.
  ADDRESS=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$BOX")
  # 'box' is a Host of an SSH configuration of this test only: ssh on PATH reads that file.
  printf 'Host box\n  HostName %s\n  User deploy\n  IdentityFile %s\n  IdentitiesOnly yes\n  BatchMode yes\n  StrictHostKeyChecking no\n  UserKnownHostsFile %s\n' \
    "$ADDRESS" "$WORK/id" "$WORK/known" >"$WORK/ssh_config"
  mkdir "$WORK/bin"
  printf '#!/bin/sh\nexec "%s" -F "%s" "$@"\n' "$(command -v ssh)" "$WORK/ssh_config" >"$WORK/bin/ssh"
  chmod +x "$WORK/bin/ssh"
  PATH="$WORK/bin:$PATH"

  t "add --docker" 0 'docker' -- ssdiskdb context add cont --docker "$BOX"
  t "docker: allow an app" 0 'my-app' -- ssdiskdb --context cont server add my-app
  t "docker: awkward text arrives as typed" 0 '^OK$' -- ssdiskdb --context cont set "it's" 'a "b" $HOME ;x'
  t "add --ssh" 0 'ssh box, sudo' -- ssdiskdb context add vps --ssh box --sudo
  t "use it" 0 'go to vps' -- ssdiskdb context use vps
  t "ssh: the same server" 0 'my-app' -- ssdiskdb server list
  t "ssh: awkward text arrives as typed" 0 '^a "b" \$HOME ;x$' -- ssdiskdb get "it's"
  t "ssh: set it too" 0 '^OK$' -- ssdiskdb set 'q; echo $(id)' "'\"\`"
  t "ssh: and read it" 0 "^'\"\`\$" -- ssdiskdb get 'q; echo $(id)'
  t "ssh: backup on the server" 0 '.' -- ssdiskdb backups create
  t "ssh: list it" 0 '\.' -- ssdiskdb backups list
  t "ssh: the exit status comes back" 1 'no key' -- ssdiskdb get nothing-here
  t "ssh: the server is named" 0 '^\[vps: ssh box, sudo\]' -- ssdiskdb info
  t "ssh: files are refused" 1 'log in to the server' -- ssdiskdb backup here.ssdb
  t "ssh: without sudo the token is not readable" 1 '.' -- bash -c 'ssdiskdb context add plain --ssh box && ssdiskdb --context plain server list'

  # Setup, doctor and dashboard there (steps 14.16 to 14.18).
  t "docker: setup" 0 'Checked: the address works' -- ssdiskdb --context cont setup web --yes
  t "docker: doctor" 0 'published ports decide' -- ssdiskdb --context cont doctor
  if curl -fsS "http://$(docker port "$BOX" 8970/tcp | head -n 1)/healthz" >/dev/null 2>&1; then
    t "docker: dashboard" 0 '^Dashboard: http://127.0.0.1:' -- ssdiskdb --context cont dashboard --no-browser
  else
    echo "SKIP docker: dashboard: published ports cannot be reached from here (inside Docker Desktop)"
  fi
  t "ssh: setup, with answers from here" 0 'typed may connect' -- bash -c "printf 'typed\n' | ssdiskdb setup"
  t "ssh: doctor" 0 ' 0 to fix' -- ssdiskdb doctor
  ssdiskdb dashboard --no-browser --port 18990 >"$WORK/tunnel" 2>&1 & TUNNEL=$!
  for _ in $(seq 50); do grep -q 'stays open' "$WORK/tunnel" && break; sleep 0.2; done
  t "ssh: the dashboard through the tunnel" 0 'setupRequired' -- curl -fsS http://127.0.0.1:18990/api/session
  kill "$TUNNEL"; wait "$TUNNEL" 2>/dev/null
  t "ssh: a host that is not there" 1 'ssh ended' -- bash -c 'ssdiskdb context add nohost --ssh nohost.invalid && ssdiskdb --context nohost dashboard --no-browser'
fi

echo "cli contexts: $pass passed, $fail failed"
exit "$fail"
