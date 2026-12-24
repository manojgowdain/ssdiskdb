#!/bin/sh
# SSDiskDB installer for Linux and macOS.
#
# On a server (engine, dashboard and CLI):
#   curl -fsSL https://ssdiskdb.js.org/install.sh | sudo sh -s -- --service   # runs in the background, also after a reboot
#   curl -fsSL https://ssdiskdb.js.org/install.sh | sh                        # only for you; start it with 'ssdiskdb start'
# On your own computer (only the CLI, to work with servers elsewhere):
#   curl -fsSL https://ssdiskdb.js.org/install.sh | sh -s -- --cli
#
# Running it again upgrades and keeps your data and settings.
#
# Options, or environment variables:
#   --cli              SSDISKDB_CLI=1            install only the CLI
#   --service          SSDISKDB_SERVICE=1        install and start the background service
#   --version 1.0.0    SSDISKDB_VERSION=1.0.0    this release instead of the latest
#                      SSDISKDB_NO_SERVICE=1     never touch a service
#                      SSDISKDB_INSTALL_ROOT, SSDISKDB_BIN_DIR, SSDISKDB_RELEASE_URL
set -eu

say() { printf '%s\n' "$@"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

fetch() { # url file
  if have curl; then curl -fsSL --retry 2 -o "$2" "$1"
  elif have wget; then wget -q -O "$2" "$1"
  else die "this needs curl or wget"; fi
}

sha256() {
  if have sha256sum; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1
}

# The npm package of 0.x, if its command is the one that runs now.
old_command() {
  found=$(command -v ssdiskdb 2>/dev/null) || return 1
  case "$(ls -l "$found") $(head -n 1 "$found" 2>/dev/null | tr -d '\0')" in
    *node_modules*|*"env node"*) printf '%s\n' "$found" ;;
    *) return 1 ;;
  esac
}

# Stops a 0.x server and copies its data before 1.0 opens the folder. The data stays where it is.
keep_old_data() {
  old=$(old_command) || return 0
  data="${SSDISKDB_DATA_DIR:-$HOME/.ssdiskdb/data}"
  say "Found SSDiskDB 0.x ($old)."
  if [ "${SSDISKDB_NO_SERVICE:-}" != 1 ]; then "$old" service stop >/dev/null 2>&1 || true; fi
  if [ -d "$data" ]; then
    backup="$HOME/.ssdiskdb/backups/pre-1.0-$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$HOME/.ssdiskdb/backups"
    chmod 700 "$HOME/.ssdiskdb/backups"
    cp -Rp "$data" "$backup" || die "cannot copy $data to $backup; nothing was installed"
    say "Copied its data to $backup"
  fi
  say "0.x stays installed. To go back: ssdiskdb self uninstall --yes, then $old service start"
}

main() {
  cli=${SSDISKDB_CLI:-0} service=${SSDISKDB_SERVICE:-0} version=${SSDISKDB_VERSION:-}
  while [ $# -gt 0 ]; do
    case "$1" in
      --cli) cli=1 ;;
      --service) service=1 ;;
      --version) [ $# -gt 1 ] || die "--version needs a release, such as 1.0.0"; version=$2; shift ;;
      --version=*) version=${1#*=} ;;
      *) die "unknown option $1 (--cli, --service, --version <release>)" ;;
    esac
    shift
  done
  if [ "$cli" = 1 ] && [ "$service" = 1 ]; then die "--cli installs no server, so it cannot be used with --service"; fi
  version=${version#v}
  case "$version" in
    0.*)
      have npm || die "SSDiskDB $version is an npm package: install Node.js 20 or newer first"
      exec npm install -g "@manojgowdain/ssdiskdb@$version" ;;
    *[!0-9A-Za-z.-]*) die "$version is not a release" ;;
  esac

  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) die "this installs on Linux and macOS. On Windows, in PowerShell: irm https://ssdiskdb.js.org/install.ps1 | iex" ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) arch=x86_64 ;;
    arm64|aarch64) arch=aarch64 ;;
    *) die "there is no SSDiskDB for $(uname -m)" ;;
  esac
  if [ "$cli" != 1 ] && [ "$os" = linux ] && ls /lib/ld-musl-* >/dev/null 2>&1; then
    die "the engine needs glibc, which this system (Alpine?) does not have. Use the Docker image, or --cli for the CLI alone"
  fi

  user=$(id -u)
  if [ "$service" = 1 ] && [ "$os" = linux ] && [ "$user" != 0 ]; then
    die "--service needs root: curl -fsSL https://ssdiskdb.js.org/install.sh | sudo sh -s -- --service"
  fi
  if [ "$user" = 0 ]; then root=/opt/ssdiskdb bin=/usr/local/bin; else root="$HOME/.ssdiskdb" bin="$HOME/.local/bin"; fi
  root=${SSDISKDB_INSTALL_ROOT:-$root} bin=${SSDISKDB_BIN_DIR:-$bin}

  if [ "$cli" = 1 ] && [ -e "$root/current/bin/ssdiskdb-server" ]; then
    die "there is a server in $root, and its CLI with it. Update it with: ssdiskdb self update"
  fi

  releases=${SSDISKDB_RELEASE_URL:-https://github.com/manojgowdain/ssdiskdb/releases}
  if [ -n "$version" ]; then sums_url="$releases/download/v$version/SHA256SUMS"; else sums_url="$releases/latest/download/SHA256SUMS"; fi
  mkdir -p "$root" "$bin"
  tmp=$(mktemp -d "$root/.download-XXXXXX")
  trap 'rm -rf "${tmp:?}"' EXIT
  trap 'exit 1' INT TERM
  fetch "$sums_url" "$tmp/SHA256SUMS" || die "cannot download the list of files of ${version:-the latest release} from $sums_url"

  kind=ssdiskdb; [ "$cli" != 1 ] || kind=ssdiskdb-cli
  # "<sum>  <kind>-<version>-<os>-<arch>.tar.gz"; the version starts with a digit.
  line=$(sed -n "s/^\([0-9a-f]\{64\}\)  *\*\{0,1\}\($kind-[0-9][0-9A-Za-z.-]*-$os-$arch\.tar\.gz\)\$/\1 \2/p" "$tmp/SHA256SUMS" | head -n 1)
  [ -n "$line" ] || die "this release has no $kind for $os $arch"
  want=${line%% *} file=${line#* }
  release=${file#"$kind-"}; release=${release%"-$os-$arch.tar.gz"}
  [ -z "$version" ] || [ "$version" = "$release" ] || die "expected $version, but the release lists $release"

  if [ -f "$root/$release/VERSION" ]; then
    say "SSDiskDB $release is already in $root."
    [ "$cli" = 1 ] || [ -f "$root/$release/bin/ssdiskdb-server" ] ||
      die "$root holds only the CLI. Remove it first: ssdiskdb self uninstall --yes"
  else
    say "Downloading $file"
    fetch "$releases/download/v$release/$file" "$tmp/$file" || die "cannot download $file"
    [ "$(sha256 "$tmp/$file")" = "$want" ] || die "$file does not have the published checksum; nothing was installed"
    mkdir "$tmp/unpacked"
    tar -xzf "$tmp/$file" -C "$tmp/unpacked" --strip-components=1 || die "cannot unpack $file; nothing was installed"
    [ "$(cat "$tmp/unpacked/VERSION")" = "$release" ] || die "$file does not hold version $release; nothing was installed"
    "$tmp/unpacked/bin/ssdiskdb" --version >/dev/null || die "the program does not run on this system; nothing was installed"
    if [ "$cli" != 1 ] && ! "$tmp/unpacked/bin/ssdiskdb-server" --help >/dev/null 2>"$tmp/why"; then
      die "the engine does not run on this system ($(head -n 1 "$tmp/why")). Use the Docker image; nothing was installed"
    fi
    chmod -R go+rX "$tmp/unpacked"
  fi
  [ "$cli" = 1 ] || keep_old_data
  [ -f "$root/$release/VERSION" ] || mv "$tmp/unpacked" "$root/$release"

  # As 'ssdiskdb self update' does: 'current' is the active version, 'previous' the one before.
  before=$(readlink "$root/current" 2>/dev/null || true)
  if [ -n "$before" ] && [ "$before" != "$release" ]; then printf '%s\n' "$before" >"$root/previous"; fi
  ln -sfn "$release" "$root/current"
  for program in "$root/current/bin/"*; do
    link="$bin/$(basename "$program")"
    if [ -e "$link" ] && [ ! -L "$link" ]; then say "Left $link alone: this installer did not make it."; continue; fi
    ln -sfn "$program" "$link"
  done
  say "Installed SSDiskDB $release in $root"

  case ":$PATH:" in
    *":$bin:"*) ;;
    *) say "Add it to your PATH: export PATH=\"$bin:\$PATH\"   (put this line in your shell's profile)" ;;
  esac

  if [ "$cli" = 1 ]; then
    say "" "Save a server, then use it:" \
      "  ssdiskdb context add prod --ssh user@your-server             # everything, through SSH" \
      "  ssdiskdb context add app ssdiskdb://<api-key>@<host>/<app>   # data only, with an app's key" \
      "  ssdiskdb info"
  elif [ "$service" = 1 ]; then
    if [ "${SSDISKDB_NO_SERVICE:-}" = 1 ]; then say "SSDISKDB_NO_SERVICE is set: no service was installed."
    else "$root/current/bin/ssdiskdb" service install; fi
  else
    say "" "Start it with: ssdiskdb start" "Or in the background, also after a reboot: run this installer with --service"
  fi
}

# The last line, so that a download cut short runs nothing.
main "$@"
