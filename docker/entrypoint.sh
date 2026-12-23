#!/bin/bash
# Runs the engine and the dashboard together. When either one stops, the container stops, so
# Docker's restart policy sees it.
#   (no arguments)   engine and dashboard
#   --flag ...       the same, with flags for the engine
#   healthcheck      exit 0 when both answer
#   other command    run that command, for example: ssdiskdb-server repair --path ...
set -euo pipefail

http="${SSDISKDB_PORT:-8971}"
dashboard="${SSDISKDB_DASHBOARD_PORT:-8970}"

answers() { # port path certificate: HTTPS first when the certificate exists, so the log stays quiet
  local first=http second=https
  if [ -f "$3" ]; then first=https second=http; fi
  curl -kfsS -m 2 "$first://127.0.0.1:$1$2" >/dev/null 2>&1 || curl -kfsS -m 2 "$second://127.0.0.1:$1$2" >/dev/null 2>&1
}
engine_answers() {
  answers "$http" /health "${SSDISKDB_TLS_CERT:-$SSDISKDB_DATA_DIR/admin-tls.json}"
}

if [ "${1:-}" = healthcheck ]; then
  engine_answers && answers "$dashboard" /healthz "$SSDISKDB_DASHBOARD_DATA_DIR/tls/cert.pem"
  exit
fi

# Docker creates bind mounts as root: hand the data folders over, then stop being root.
if [ "$(id -u)" = 0 ]; then
  mkdir -p "$SSDISKDB_DATA_DIR" "$SSDISKDB_DASHBOARD_DATA_DIR"
  find "$SSDISKDB_DATA_DIR" "$SSDISKDB_DASHBOARD_DATA_DIR" ! -user ssdiskdb -exec chown -h ssdiskdb:ssdiskdb {} +
  export HOME=/data
  exec setpriv --reuid=ssdiskdb --regid=ssdiskdb --init-groups --no-new-privs "$0" "$@"
fi

if [ $# -gt 0 ] && [ "${1#--}" = "$1" ] && [ "$1" != start ]; then exec "$@"; fi

pids=()
stop() { trap '' TERM INT; [ ${#pids[@]} -eq 0 ] || kill -TERM "${pids[@]}" 2>/dev/null || true; }
trap stop TERM INT

ssdiskdb-server "$@" & pids+=($!)
# The dashboard needs the admin token that the engine writes on its first start.
for _ in $(seq 300); do
  engine_answers && break
  kill -0 "${pids[0]}" 2>/dev/null || break
  sleep 0.2
done
code=0
if kill -0 "${pids[0]}" 2>/dev/null; then
  ssdiskdb-dashboard --engine-admin "127.0.0.1:${SSDISKDB_ADMIN_PORT:-8973}" \
    --engine-token-file "$SSDISKDB_DATA_DIR/admin.token" \
    --engine-config-db "$SSDISKDB_DATA_DIR/ssdiskdb-config.sqlite" & pids+=($!)
fi
wait -n || code=$?
stop
wait || true
exit "$code"
