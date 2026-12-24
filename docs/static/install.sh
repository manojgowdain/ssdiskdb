#!/usr/bin/env bash
# SSDiskDB installer for Linux, macOS and Git Bash on Windows
#
#   curl -fsSL https://ssdiskdb.js.org/install.sh | bash
#
# Installs Node.js if there is none, installs the ssdiskdb command, and runs
# the server in the background (systemd, launchd or a Windows sign-in entry).
# Running it again upgrades SSDiskDB and keeps your data and settings.
#
# Settings, as environment variables of bash:
#   SSDISKDB_NO_SERVICE=1     only install the command, run nothing
#   SSDISKDB_VERSION=0.5.1    install this version instead of the latest 0.5
#   SSDISKDB_SERVICE_ARGS=""  options for 'ssdiskdb service install', such as "--port 9000"
#
# In PowerShell use: irm https://ssdiskdb.js.org/install.ps1 | iex

set -euo pipefail

NODE_MAJOR=24          # What gets installed when Node.js is missing.
MIN_NODE="20.19.0"
PACKAGE="${SSDISKDB_PACKAGE:-@manojgowdain/ssdiskdb@${SSDISKDB_VERSION:-0.5}}"

if [ -t 1 ]; then BOLD=$'\033[1m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; RED=$'\033[31m'; OFF=$'\033[0m'
else BOLD=""; GREEN=""; YELLOW=""; RED=""; OFF=""; fi

step() { printf '\n%s%s%s\n' "$BOLD" "$1" "$OFF"; }
ok() { printf '%s✓%s %s\n' "$GREEN" "$OFF" "$1"; }
warn() { printf '%s!%s %s\n' "$YELLOW" "$OFF" "$1"; }
die() { printf '%s✗%s %s\n' "$RED" "$OFF" "$1" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# Runs a command as root: directly when already root, else through sudo.
as_root() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif have sudo; then sudo "$@"
  else die "This needs administrator rights and there is no sudo. Run the installer as root."; fi
}

detect_system() {
  case "$(uname -s)" in
    Linux) SYSTEM=linux; NAME="Linux" ;;
    Darwin) SYSTEM=macos; NAME="macOS" ;;
    MINGW*|MSYS*|CYGWIN*) SYSTEM=windows; NAME="Windows" ;;
    *) die "SSDiskDB runs on Linux, macOS and Windows; this is $(uname -s)." ;;
  esac
  if [ "$SYSTEM" = linux ] && [ -r /etc/os-release ]; then
    NAME="$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-Linux}")"
  fi
  ok "$NAME ($(uname -m))"
}

# True if the installed Node.js is new enough.
node_ok() {
  have node && have npm && node -e '
    const need = process.argv[1].split(".").map(Number), have = process.versions.node.split(".").map(Number);
    const i = need.findIndex((part, index) => part !== have[index]);
    process.exit(i < 0 || have[i] > need[i] ? 0 : 1);' "$MIN_NODE"
}

install_node() {
  if have brew; then
    brew install node
  elif [ "$SYSTEM" != linux ]; then
    die "Node.js $MIN_NODE or newer is needed. Install it from https://nodejs.org/ and run this again."
  elif have apt-get; then
    as_root apt-get update -y
    as_root apt-get install -y curl ca-certificates gnupg
    as_root mkdir -p /etc/apt/keyrings
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | as_root gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" | as_root tee /etc/apt/sources.list.d/nodesource.list >/dev/null
    as_root apt-get update -y
    as_root apt-get install -y nodejs
  elif have dnf || have yum; then
    curl -fsSL "https://rpm.nodesource.com/setup_${NODE_MAJOR}.x" | as_root bash -
    if have dnf; then as_root dnf install -y nodejs; else as_root yum install -y nodejs; fi
  elif have apk; then
    as_root apk add --no-cache nodejs npm
  elif have pacman; then
    as_root pacman -Sy --noconfirm nodejs npm
  else
    die "No supported package manager was found. Install Node.js $MIN_NODE or newer from https://nodejs.org/ and run this again."
  fi
}

ensure_node() {
  if node_ok; then ok "Node.js $(node -v)"; return; fi
  if have node; then
    # Replacing someone's Node.js could break their other programs.
    die "SSDiskDB needs Node.js $MIN_NODE or newer, and this is $(node -v). Upgrade it (https://nodejs.org/) and run this again."
  fi
  step "Installing Node.js $NODE_MAJOR"
  install_node
  hash -r
  node_ok || die "Node.js is still not available or too old. Install it from https://nodejs.org/ and run this again."
  ok "Node.js $(node -v)"
}

has_service_command() { ssdiskdb --help 2>/dev/null | grep -q '^ *service '; }

install_package() {
  step "Installing SSDiskDB"
  local prefix target bin
  prefix="$(npm prefix -g)"
  if [ "$SYSTEM" = windows ]; then prefix="$(cygpath -u "$prefix")"; target="$prefix"; bin="$prefix"
  else target="$prefix/lib/node_modules"; bin="$prefix/bin"; fi
  PATH="$bin:$PATH"
  # Files of a running server cannot be replaced on Windows, and it should restart on the new version anyway.
  if have ssdiskdb && has_service_command && ssdiskdb service status >/dev/null 2>&1; then
    ok "Stopping the running service for the upgrade"
    ssdiskdb service stop >/dev/null
  fi
  while [ ! -e "$target" ]; do target="$(dirname "$target")"; done
  if [ "$SYSTEM" = windows ] || [ -w "$target" ]; then
    npm install -g "$PACKAGE" --no-fund --no-audit
  else
    as_root npm install -g "$PACKAGE" --no-fund --no-audit
  fi
  hash -r
  have ssdiskdb || die "npm finished, but the ssdiskdb command is missing from $bin."
  ok "$(ssdiskdb --version)"
}

run_service() {
  if [ "${SSDISKDB_NO_SERVICE:-}" = 1 ]; then
    printf '\nStart it when you like:\n  ssdiskdb start             in this terminal\n  ssdiskdb service install   in the background, and after every restart\n'
    return
  fi
  if ! has_service_command; then
    warn "This version cannot run in the background by itself. Start it with: ssdiskdb start"
    return
  fi
  step "Starting SSDiskDB in the background"
  # Word splitting is wanted: the variable holds several options.
  # shellcheck disable=SC2086
  if ! ssdiskdb service install ${SSDISKDB_SERVICE_ARGS:-}; then
    die "SSDiskDB is installed but did not start. Fix the problem above, then run: ssdiskdb service install"
  fi
}

# In a function, so that a download cut short runs nothing.
main() {
  printf '%sSSDiskDB installer%s\n' "$BOLD" "$OFF"
  detect_system
  ensure_node
  install_package
  run_service
  printf '\nGuide: https://ssdiskdb.js.org/guides/how-to-install-ssdiskdb/\n'
}

main "$@"
