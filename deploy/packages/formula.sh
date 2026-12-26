#!/usr/bin/env bash
# Writes the Homebrew formula of a release (step 14.6) from its SHA256SUMS:
#   deploy/packages/formula.sh <version> <SHA256SUMS> [<address of the release's files>] >ssdiskdb.rb
set -euo pipefail
version=$1 sums=$2 base=${3:-https://github.com/manojgowdain/ssdiskdb/releases/download/v$1}
file() { # os, arch
  local name="ssdiskdb-$version-$1-$2.tar.gz" sum
  sum=$(awk -v name="$name" '{ sub(/^\*/, "", $2) } $2 == name { print $1 }' "$sums")
  [ -n "$sum" ] || { echo "$sums has no $name" >&2; exit 1; }
  printf '      url "%s/%s"\n      sha256 "%s"' "$base" "$name" "$sum"
}
mac_arm=$(file darwin aarch64) mac_intel=$(file darwin x86_64) linux_arm=$(file linux aarch64) linux_intel=$(file linux x86_64)
cat <<EOF
class Ssdiskdb < Formula
  desc "Key-value database that keeps its data on disk and answers Redis clients"
  homepage "https://ssdiskdb.manojgowda.in/"
  version "$version"
  license "Apache-2.0"

  on_macos do
    on_arm do
$mac_arm
    end
    on_intel do
$mac_intel
    end
  end

  on_linux do
    on_arm do
$linux_arm
    end
    on_intel do
$linux_intel
    end
  end

  def install
    bin.install Dir["bin/*"]
  end

  def caveats
    <<~TEXT
      Start SSDiskDB now and at every login:   ssdiskdb service install
      Then create your first app:              ssdiskdb setup
      Before "brew uninstall":                 ssdiskdb service uninstall
    TEXT
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/ssdiskdb --version")
  end
end
EOF
