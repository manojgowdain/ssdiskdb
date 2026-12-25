#!/usr/bin/env bash
# Builds ssdiskdb-<version>-linux-<arch>.deb and .rpm from built programs (step 14.6). Needs Go.
#   deploy/packages/build.sh <version> <x86_64|aarch64> <folder with the programs> <output folder>
set -euo pipefail
[ $# = 4 ] || { sed -n '2,3p' "$0"; exit 2; }
mkdir -p "$4"
PROGRAMS=$(realpath "$3") out=$(realpath "$4")
case $2 in x86_64) PACKAGE_ARCH=amd64 ;; aarch64) PACKAGE_ARCH=arm64 ;; *) echo "unknown processor $2" >&2; exit 2 ;; esac
export PROGRAMS PACKAGE_ARCH PACKAGE_VERSION=$1
cd "$(dirname "$0")/../.."
chmod 755 "$PROGRAMS"/ssdiskdb*
for kind in deb rpm; do
  go run github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.49.2 package -f deploy/packages/nfpm.yaml -p "$kind" -t "$out/ssdiskdb-$1-linux-$2.$kind"
done
