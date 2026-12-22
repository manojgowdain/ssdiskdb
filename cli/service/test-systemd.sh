#!/usr/bin/env bash
# Pass a Linux image containing systemd, curl, Python 3 and the three SSDiskDB binaries.
set -euo pipefail
export MSYS_NO_PATHCONV=1

image=${1:?Usage: bash cli/service/test-systemd.sh SYSTEMD_IMAGE}
container=$(docker run -d --privileged --cgroupns=private \
    --tmpfs /run --tmpfs /run/lock --stop-signal SIGRTMIN+3 --stop-timeout 30 \
    --entrypoint /sbin/init "$image")
trap 'docker rm -f "$container" >/dev/null 2>&1' EXIT

wait_for_systemd() {
    for _ in $(seq 1 45); do
        if docker exec "$container" systemctl show-environment >/dev/null 2>&1; then
            return
        fi
        sleep 1
    done
    echo 'systemd did not start' >&2
    exit 1
}

wait_for_health() {
    docker exec "$container" bash -ec '
        for _ in $(seq 1 45); do
            if systemctl is-active --quiet ssdiskdb-server.service &&
               systemctl is-active --quiet ssdiskdb-dashboard.service &&
               curl -fsS http://127.0.0.1:8971/health >/dev/null &&
               ssdiskdb health >/dev/null; then
                echo "Engine and dashboard are healthy"
                exit 0
            fi
            sleep 1
        done
        exit 1'
}

wait_for_systemd
docker exec "$container" bash -ec 'ssdiskdb service install > /root/ssdb-install.log 2>&1 || { sed "/token=/d" /root/ssdb-install.log; exit 1; }'
wait_for_health
docker exec -i "$container" bash -se <<'CHECK'
systemd-analyze verify /etc/systemd/system/ssdiskdb-server.service /etc/systemd/system/ssdiskdb-dashboard.service
for unit in ssdiskdb-server.service ssdiskdb-dashboard.service; do
    systemctl is-enabled --quiet "$unit"
    pid=$(systemctl show "$unit" --property=MainPID --value)
    test "$(ps -p "$pid" -o user=)" = ssdiskdb
done
test "$(stat -c '%a:%U:%G' /var/lib/ssdiskdb)" = '700:ssdiskdb:ssdiskdb'
ssdiskdb service status > /root/ssdb-status.log
grep -q ssdiskdb-server.service /root/ssdb-status.log
grep -q ssdiskdb-dashboard.service /root/ssdb-status.log
ssdiskdb service logs > /root/ssdb-service.log
grep -q 'SSDiskDB engine started' /root/ssdb-service.log
grep -q 'ssdiskdb-dashboard listening' /root/ssdb-service.log
python3 - <<'PY'
import json, re, urllib.request
from pathlib import Path
token = re.search(r'/setup\?token=(\S+)', Path('/root/ssdb-install.log').read_text()).group(1)
request = urllib.request.Request('http://127.0.0.1:8970/api/setup',
    json.dumps({'token': token, 'username': 'service-test', 'password': 'disposable-service-test-only'}).encode(),
    {'Content-Type': 'application/json'})
with urllib.request.urlopen(request, timeout=10) as response:
    assert json.load(response)['role'] == 'admin'
print('Dashboard first-run setup passed')
PY
sha256sum /var/lib/ssdiskdb/data/admin.token /etc/ssdiskdb/config.toml > /root/ssdb-files.sha
ssdiskdb service stop
if systemctl is-active --quiet ssdiskdb-server.service || systemctl is-active --quiet ssdiskdb-dashboard.service; then
    echo 'Services remained active after stop' >&2
    exit 1
fi
ssdiskdb service start
ssdiskdb service install > /root/ssdb-reinstall.log
CHECK
wait_for_health

before=$(docker exec "$container" systemctl show ssdiskdb-server.service --property=InvocationID --value)
docker restart "$container" >/dev/null
wait_for_systemd
wait_for_health
after=$(docker exec "$container" systemctl show ssdiskdb-server.service --property=InvocationID --value)
test -n "$before"
test -n "$after"
test "$before" != "$after"
docker exec -i "$container" bash -se <<'CHECK'
sha256sum -c /root/ssdb-files.sha
python3 - <<'PY'
import json, urllib.request
request = urllib.request.Request('http://127.0.0.1:8970/api/login',
    json.dumps({'username': 'service-test', 'password': 'disposable-service-test-only'}).encode(),
    {'Content-Type': 'application/json'})
with urllib.request.urlopen(request, timeout=10) as response:
    assert json.load(response)['role'] == 'admin'
print('Dashboard account persisted after reboot')
PY
ssdiskdb service uninstall
ssdiskdb service uninstall
for unit in ssdiskdb-server.service ssdiskdb-dashboard.service; do
    if systemctl is-active --quiet "$unit"; then
        echo "$unit remained active after uninstall" >&2
        exit 1
    fi
    test ! -e "/etc/systemd/system/$unit"
    test ! -e "/etc/systemd/system/multi-user.target.wants/$unit"
done
sha256sum -c /root/ssdb-files.sha
test -f /var/lib/ssdiskdb/dashboard/dashboard.sqlite
CHECK
echo 'Linux systemd service integration passed'
