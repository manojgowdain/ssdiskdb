#!/usr/bin/env bash
# Packs built programs into the release archives of one platform (plan G.8):
#   ssdiskdb-<version>-<os>-<arch>        engine, dashboard and CLI, for a server
#   ssdiskdb-cli-<version>-<os>-<arch>    the CLI alone, for your own computer
# as .tar.gz, or .zip on Windows.
#   deploy/bundle.sh <version> <linux|darwin|windows> <x86_64|aarch64> <folder with the programs> <output folder>
# After packing every platform into one folder: (cd <output folder> && sha256sum ssdiskdb-* > SHA256SUMS)
set -euo pipefail
[ $# = 5 ] || { sed -n '2,7p' "$0"; exit 2; }
version=$1 os=$2 arch=$3 programs=$4 out=$5
root=$(cd "$(dirname "$0")/.." && pwd)
exe=; [ "$os" != windows ] || exe=.exe
case "$(uname -s):$os" in
  MINGW*:windows|MSYS*:windows) ;;
  MINGW*|MSYS*) echo "pack $os on Linux or macOS: Windows does not keep the programs' executable flag" >&2; exit 1 ;;
esac
stage=$(mktemp -d); trap 'rm -rf "${stage:?}"' EXIT
mkdir -p "$out"; out=$(cd "$out" && pwd)

pack() { # archive name, programs...
  local name=$1; shift
  mkdir -p "$stage/$name/bin"
  for program in "$@"; do install -m 755 "$programs/$program$exe" "$stage/$name/bin/"; done
  echo "$version" >"$stage/$name/VERSION"
  cp "$root/LICENSE" "$root/README.md" "$stage/$name/"
  if [ "$os" = windows ]; then
    (cd "$stage" && "${PYTHON:-python3}" -m zipfile -c "$name.zip" "$name" && mv -f "$name.zip" "$out/")
  else
    tar -C "$stage" -czf "$out/$name.tar.gz" "$name"
  fi
  echo "$name"
}
pack "ssdiskdb-$version-$os-$arch" ssdiskdb ssdiskdb-server ssdiskdb-dashboard
pack "ssdiskdb-cli-$version-$os-$arch" ssdiskdb
