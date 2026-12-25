#!/bin/sh
# Installs, updates and removes the .deb or .rpm packages (step 14.6), as root on a disposable
# Linux computer or container. With systemd it also runs the service.
#   deploy/packages/test.sh <older package> <newer package> <version of the newer programs>
set -eu
older=$(realpath "$1") newer=$(realpath "$2") version=$3
say() { printf 'ok  %s\n' "$*"; }
case $newer in
  *.deb) install() { DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$1" >/tmp/log 2>&1 || { cat /tmp/log; exit 1; }; }
         remove() { apt-get remove -y -qq ssdiskdb >/tmp/log 2>&1 || { cat /tmp/log; exit 1; }; } ;;
  *.rpm) install() { dnf install -y -q "$1" >/tmp/log 2>&1 || { cat /tmp/log; exit 1; }; }
         remove() { dnf remove -y -q ssdiskdb >/tmp/log 2>&1 || { cat /tmp/log; exit 1; }; } ;;
esac
healthy() { for _ in $(seq 60); do ssdiskdb health >/dev/null 2>&1 && return; sleep 0.5; done; echo "the engine does not answer"; exit 1; }
main_pid() { systemctl show ssdiskdb-server.service --property=MainPID --value; }
systemd=0; [ ! -d /run/systemd/system ] || systemd=1

install "$older"
ssdiskdb self update 2>&1 | grep -q 'apt, dnf or Homebrew'; say "self update points at the package manager"
if [ "$systemd" = 1 ]; then
  ssdiskdb service install >/dev/null; healthy
  grep -q '^ExecStart=/usr/bin/ssdiskdb-server' /etc/systemd/system/ssdiskdb-server.service; say "the service runs the package's programs"
  before=$(main_pid)
else
  ssdiskdb-server start --path /tmp/data >/tmp/engine 2>&1 & engine=$!
  healthy; kill $engine; wait $engine || true; say "the engine starts"
fi

install "$newer"
ssdiskdb --version | grep -qF "$version"; say "updated to $version"
if [ "$systemd" = 1 ]; then healthy; [ "$(main_pid)" != "$before" ]; say "the update restarted the service"; fi

remove
if [ -e /usr/bin/ssdiskdb ]; then echo "still installed"; exit 1; fi; say "removed"
if [ "$systemd" = 1 ]; then
  if [ -e /etc/systemd/system/ssdiskdb-server.service ] || systemctl is-active -q ssdiskdb-server.service; then echo "the service is still there"; exit 1; fi
  [ -f /var/lib/ssdiskdb/data/CURRENT ]; say "the service is gone and the data stays"
fi
