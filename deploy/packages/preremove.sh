#!/bin/sh
# Before a removal (dpkg says "remove", rpm 0), not before an update: stop and remove the
# service. The data in /var/lib/ssdiskdb and the settings in /etc/ssdiskdb stay.
set -e
case "${1:-}" in
  remove | 0)
    if grep -qs '^ExecStart=/usr/bin/' /etc/systemd/system/ssdiskdb-server.service; then
      /usr/bin/ssdiskdb service uninstall
    fi ;;
esac
