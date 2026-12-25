#!/bin/sh
# After an install or an update. An update goes on with the new programs; a first
# install starts nothing by itself.
set -e
unit=/etc/systemd/system/ssdiskdb-server.service
if [ ! -f "$unit" ]; then
  echo "SSDiskDB is installed. To start it now and after every reboot: sudo ssdiskdb service install"
elif grep -q '^ExecStart=/usr/bin/' "$unit" && [ -d /run/systemd/system ] && systemctl is-active -q ssdiskdb-server.service; then
  systemctl restart ssdiskdb-server.service ssdiskdb-dashboard.service
fi
