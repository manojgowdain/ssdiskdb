#!/usr/bin/env bash
# The simple address ssdiskdb://<key>@<name>/<app> through a TLS ingress (step 14.8): gRPC, REST
# and Redis clients must reach the same data, and a wrong key none. For a disposable Linux
# computer (CI): it adds a name to /etc/hosts and uses ports 443 and 6380.
#   bash conformance/ingress/check.sh <ssdiskdb-server>
# Needs docker, openssl, node and a built node-sdk/.
set -euo pipefail
server=$(realpath "$1")
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'docker rm -f ssdb-ingress >/dev/null 2>&1 || true; [ -z "${engine:-}" ] || kill "$engine"; rm -rf "${work:?}"' EXIT
name=db.example.test
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$name" -addext "subjectAltName=DNS:$name" \
  -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null
chmod 644 "$work/key.pem"
grep -q "$name" /etc/hosts || echo "127.0.0.1 $name" | sudo tee -a /etc/hosts >/dev/null
mkdir "$work/data"
cp ../corpus/sqlite/v0.5-config.sqlite "$work/data/ssdiskdb-config.sqlite"
SSDISKDB_RESP_PASSWORD=$(openssl rand -hex 16) "$server" --path "$work/data" --resp-port 6379 >"$work/log" 2>&1 & engine=$!
docker run -d --name ssdb-ingress --network host -v "$PWD/nginx.conf:/etc/nginx/nginx.conf:ro" -v "$work:/certs:ro" nginx:1.29 >/dev/null
for _ in $(seq 50); do curl -fsS --cacert "$work/cert.pem" "https://$name/health" >/dev/null 2>&1 && break; sleep 0.2; done
NODE_EXTRA_CA_CERTS="$work/cert.pem" GRPC_DEFAULT_SSL_ROOTS_FILE_PATH="$work/cert.pem" node check.mjs "$name" ||
  { cat "$work/log"; docker logs ssdb-ingress; exit 1; }
