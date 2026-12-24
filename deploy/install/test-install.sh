#!/bin/sh
# install.sh in a clean, disposable container (step 14.2; the matrix of 14.4 runs it too):
#   SSDISKDB_RELEASE_URL=http://<host>:<port> sh test-install.sh <install.sh> <older release> <newer release>
# The release server has both releases, 'latest' pointing at the newer one, and
# release 9.9.9 whose published checksum is wrong. Needs curl or wget.
set -u
[ -f /.dockerenv ] || { echo "run this in a disposable container"; exit 2; }
installer=$1 older=$2 newer=$3
pass=0 fail=0
# t <label> <exit code> <grep -E pattern or ''> command...
t() {
  label=$1 want=$2 pattern=$3; shift 3
  out=$("$@" 2>&1); code=$?
  if [ "$code" = "$want" ] && { [ -z "$pattern" ] || printf '%s\n' "$out" | grep -qE -- "$pattern"; }; then
    pass=$((pass+1)); echo "PASS $label"
  else
    fail=$((fail+1)); echo "FAIL $label: exit $code (want $want): $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)"
  fi
}
# shellcheck disable=SC2329  # called through t
gone() { ! ls "$@" >/dev/null 2>&1; }

# The CLI alone, for a user without root rights.
HOME=/tmp/laptop; mkdir -p "$HOME"; export HOME
export SSDISKDB_INSTALL_ROOT="$HOME/.ssdiskdb" SSDISKDB_BIN_DIR="$HOME/.local/bin"
t "cli: older release" 0 "Installed SSDiskDB $older" sh "$installer" --cli --version "$older"
PATH="$HOME/.local/bin:$PATH"
t "cli: runs" 0 "^ssdiskdb $older" ssdiskdb --version
t "cli: no server came with it" 0 "" gone "$HOME/.ssdiskdb/current/bin/ssdiskdb-server" "$HOME/.local/bin/ssdiskdb-server"
t "cli: contexts work" 0 "Saved prod" ssdiskdb context add prod --ssh me@example.com
t "cli: self update" 0 "$older -> $newer" ssdiskdb self update
t "cli: still no server" 0 "" gone "$HOME/.ssdiskdb/current/bin/ssdiskdb-server"
t "cli: rollback" 0 "$newer -> $older" ssdiskdb self rollback
t "cli: run again to upgrade" 0 "Installed SSDiskDB $newer" sh "$installer" --cli
t "cli: wrong checksum installs nothing" 1 "published checksum" sh "$installer" --cli --version 9.9.9
t "cli: and changes nothing" 0 "^ssdiskdb $newer" ssdiskdb --version
t "cli: no such release" 1 "cannot download" sh "$installer" --cli --version 8.8.8
t "cli and service together" 1 "cannot be used with --service" sh "$installer" --cli --service
t "cli: a mistyped option" 1 "unknown option" sh "$installer" --clii
t "cli: uninstall" 0 "uninstalled" ssdiskdb self uninstall --yes
t "cli: links are gone" 0 "" gone "$HOME/.local/bin/ssdiskdb"
t "cli: contexts are kept" 0 "prod" cat "$HOME/.config/ssdiskdb/contexts.json"

# The server.
unset SSDISKDB_INSTALL_ROOT SSDISKDB_BIN_DIR
if ls /lib/ld-musl-* >/dev/null 2>&1; then
  t "server: refused without glibc" 1 "Docker image" sh "$installer"
else
  # A 0.x install: its npm command, and a data folder.
  mkdir -p "$HOME/lib/node_modules/x" "$HOME/npm" "$HOME/.ssdiskdb/data"
  printf '#!/usr/bin/env node\n' >"$HOME/lib/node_modules/x/cli.js"; chmod +x "$HOME/lib/node_modules/x/cli.js"
  ln -s "$HOME/lib/node_modules/x/cli.js" "$HOME/npm/ssdiskdb"
  echo old >"$HOME/.ssdiskdb/data/CURRENT"
  PATH="$HOME/npm:$PATH"
  t "server: older release, over 0.x" 0 "Copied its data" sh "$installer" --version "$older"
  t "server: the copy is complete" 0 "^old$" sh -c "cat $HOME/.ssdiskdb/backups/pre-1.0-*/CURRENT"
  t "server: the data is untouched" 0 "^old$" cat "$HOME/.ssdiskdb/data/CURRENT"
  rm "${HOME:?}/npm/ssdiskdb"; hash -r
  t "server: runs" 0 "^ssdiskdb $older" ssdiskdb --version
  t "server: all three programs" 0 "" ls -L /usr/local/bin/ssdiskdb-server /usr/local/bin/ssdiskdb-dashboard
  t "server: --cli is refused" 1 "there is a server" sh "$installer" --cli
  ssdiskdb-server --path /tmp/data --port 18971 --grpc-port 18972 --admin-port 18973 >/tmp/log 2>&1 & engine=$!
  i=0; while [ $i -lt 50 ] && ! ssdiskdb info --path /tmp/data --admin 127.0.0.1:18973 >/dev/null 2>&1; do sleep 0.2; i=$((i+1)); done
  t "server: answers" 0 "^OK$" ssdiskdb set kept yes --path /tmp/data --admin 127.0.0.1:18973
  kill $engine; wait $engine 2>/dev/null
  t "server: self update" 0 "$older -> $newer" ssdiskdb self update
  t "server: all three programs, newer" 0 "/$newer/" readlink -f /usr/local/bin/ssdiskdb-server
  t "server: rollback" 0 "$newer -> $older" ssdiskdb self rollback
  t "server: uninstall" 0 "uninstalled" ssdiskdb self uninstall --yes
fi
echo "install.sh: $pass passed, $fail failed"
exit "$fail"
