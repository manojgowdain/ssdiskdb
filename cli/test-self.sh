#!/usr/bin/env bash
# Step 9.13 check: `ssdiskdb self update|rollback|uninstall` on the install layout of
# plan G.8, in a disposable Linux container (it writes ~/.ssdiskdb and ~/.local/bin).
# Builds 1.0.0-rc1 and 1.0.0-rc2 bundles from this tree, serves them from a local
# release server, installs rc1 as install.sh will, then: update to rc2, a bad
# checksum, rollback, update to latest, uninstall keeping data, reinstall, purge.
# Needs go, python3, curl and a built ssdiskdb-server and ssdiskdb-dashboard on PATH.
#   bash cli/test-self.sh            (refuses to run outside a container)
set -u
cd "$(dirname "$0")/.."
[ -f /.dockerenv ] || [ "${SSDISKDB_SELF_TEST_ANYWHERE:-}" = 1 ] || { echo "run this in a disposable container"; exit 2; }

WORK=$(mktemp -d /tmp/ssdb-self-XXXX)
ROOT=$HOME/.ssdiskdb BIN=$HOME/.local/bin
OS=linux ARCH=$(uname -m)
SERVER=
trap '[ -n "$SERVER" ] && kill "$SERVER" 2>/dev/null; rm -rf "$WORK"' EXIT

# bundle <version>: ssdiskdb-<v>-linux-<arch>.tar.gz in $WORK/releases/download/v<v>/
bundle() {
  local v=$1 name="ssdiskdb-$1-$OS-$ARCH" dir="$WORK/releases/download/v$1"
  mkdir -p "$WORK/stage/$name/bin" "$dir"
  (cd cli && go build -ldflags "-X github.com/manojgowdain/ssdiskdb/cli/internal/version.Version=$v" -o "$WORK/stage/$name/bin/ssdiskdb" ./cmd/ssdiskdb) || exit 1
  cp "$(command -v ssdiskdb-server)" "$(command -v ssdiskdb-dashboard)" "$WORK/stage/$name/bin/"
  echo "$v" > "$WORK/stage/$name/VERSION"
  tar -C "$WORK/stage" -czf "$dir/$name.tar.gz" "$name"
  (cd "$dir" && sha256sum "$name.tar.gz" > SHA256SUMS)
}
bundle 1.0.0-rc1
bundle 1.0.0-rc2
bundle 1.0.0-rc3
# rc3's published checksum is wrong: an update to it must install nothing.
sed -i 's/^[0-9a-f]\{8\}/00000000/' "$WORK/releases/download/v1.0.0-rc3/SHA256SUMS"
mkdir -p "$WORK/releases/latest/download"
cp "$WORK/releases/download/v1.0.0-rc2/SHA256SUMS" "$WORK/releases/latest/download/"

python3 -m http.server 18090 --bind 127.0.0.1 --directory "$WORK/releases" >"$WORK/http.log" 2>&1 &
SERVER=$!
for _ in $(seq 1 50); do curl -fsS http://127.0.0.1:18090/ >/dev/null 2>&1 && break; sleep 0.1; done
export SSDISKDB_RELEASE_URL=http://127.0.0.1:18090

# What install.sh will do for a user install (G.8 step 3), with rc1.
install_rc1() {
  mkdir -p "$ROOT/1.0.0-rc1" "$BIN"
  tar -C "$ROOT/1.0.0-rc1" --strip-components=1 -xzf "$WORK/releases/download/v1.0.0-rc1/ssdiskdb-1.0.0-rc1-$OS-$ARCH.tar.gz"
  ln -sfn 1.0.0-rc1 "$ROOT/current"
  for c in ssdiskdb ssdiskdb-server ssdiskdb-dashboard; do ln -sfn "$ROOT/current/bin/$c" "$BIN/$c"; done
  mkdir -p "$ROOT/data" && echo keep > "$ROOT/data/MANIFEST-keep"
}
install_rc1
export PATH="$BIN:$PATH"
hash -r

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

t "rc1 installed"            0 '^ssdiskdb 1\.0\.0-rc1$'           -- ssdiskdb version
t "update to rc2"            0 'Updated SSDiskDB 1\.0\.0-rc1 -> 1\.0\.0-rc2' -- ssdiskdb self update --version 1.0.0-rc2
t "rc2 runs"                 0 '^ssdiskdb 1\.0\.0-rc2$'           -- ssdiskdb version
t "server link follows"      0 "$ROOT/1\.0\.0-rc2/bin/ssdiskdb-server" -- readlink -f "$BIN/ssdiskdb-server"
t "engine from rc2 starts"   0 'ssdiskdb-server'                  -- ssdiskdb-server --version
t "same version again"       0 'already the current version'      -- ssdiskdb self update --version 1.0.0-rc2
t "bad checksum aborts"      1 'checksum mismatch .*nothing was installed' -- ssdiskdb self update --version 1.0.0-rc3
t "rc3 not unpacked"         1 ''                                 -- test -e "$ROOT/1.0.0-rc3"
t "still rc2"                0 '^ssdiskdb 1\.0\.0-rc2$'           -- ssdiskdb version
t "missing release"          1 'cannot download the release checksums' -- ssdiskdb self update --version 9.9.9
t "rollback"                 0 'Rolled back SSDiskDB 1\.0\.0-rc2 -> 1\.0\.0-rc1' -- ssdiskdb self rollback
t "rc1 again"                0 '^ssdiskdb 1\.0\.0-rc1$'           -- ssdiskdb version
t "update to latest"         0 '-> 1\.0\.0-rc2'                   -- ssdiskdb self update
t "latest again"             0 'already the latest version'       -- ssdiskdb self update
t "data untouched"           0 '^keep$'                           -- cat "$ROOT/data/MANIFEST-keep"
t "uninstall needs --yes"    1 'add --yes to confirm'             -- ssdiskdb self uninstall
t "uninstall"                0 'Data was kept'                    -- ssdiskdb self uninstall --yes
t "links gone"               1 ''                                 -- test -e "$BIN/ssdiskdb"
t "versions gone"            0 '^data$'                           -- ls "$ROOT"
t "data kept"                0 '^keep$'                           -- cat "$ROOT/data/MANIFEST-keep"
install_rc1
hash -r
t "reinstalled"              0 '^ssdiskdb 1\.0\.0-rc1$'           -- ssdiskdb version
t "purge needs --yes"        1 'ALL ITS DATA'                     -- ssdiskdb self uninstall --purge-data
t "purge"                    0 'and its data were removed'        -- ssdiskdb self uninstall --purge-data --yes
t "root gone"                1 ''                                 -- test -e "$ROOT"
t "not installed"            1 'not part of an install made by install.sh' -- "$WORK/stage/ssdiskdb-1.0.0-rc2-$OS-$ARCH/bin/ssdiskdb" self rollback

echo "cli self: $pass passed, $fail failed"
exit "$fail"
