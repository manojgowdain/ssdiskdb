#!/bin/sh
# SSDiskDB in Docker, on Linux or macOS:
#   curl -fsSL https://ssdiskdb.js.org/docker-install.sh | sh
#
# Saves docker-compose.yml in ~/ssdiskdb, starts it and prints the one-time setup link.
# Running it again upgrades and keeps your data. A 0.5 installation made by the earlier
# version of this script is stopped, its data copied, and 1.0 started on it.
#
#   SSDISKDB_HOME=<folder>     instead of ~/ssdiskdb
#   SSDISKDB_VERSION=1.0.0     this version of the image instead of the newest 1.x
#   SSDISKDB_COMPOSE_URL       another Compose file
#   SSDISKDB_NO_PULL=1         use the image that is already on this computer
set -eu

say() { printf '%s\n' "$@"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

main() {
  dir=${SSDISKDB_HOME:-$HOME/ssdiskdb}
  url=${SSDISKDB_COMPOSE_URL:-https://ssdiskdb.js.org/docker-compose.yml}
  command -v docker >/dev/null 2>&1 ||
    die "install Docker first: https://docs.docker.com/engine/install/ (on a Linux server: curl -fsSL https://get.docker.com | sh)"
  docker info >/dev/null 2>&1 || die "Docker does not answer. Start it, or run this as a user who may use it"
  docker compose version >/dev/null 2>&1 || die "Docker Compose is missing: https://docs.docker.com/compose/install/"

  mkdir -p "$dir"
  cd "$dir"
  curl -fsSL --retry 2 -o .docker-compose.new "$url" || die "cannot download $url"
  if [ -n "${SSDISKDB_VERSION:-}" ]; then
    case "$SSDISKDB_VERSION" in *[!0-9A-Za-z.-]*) die "$SSDISKDB_VERSION is not a version" ;; esac
    if [ -f .env ] && grep -v '^SSDISKDB_VERSION=' .env >.env.new; then :; else : >.env.new; fi
    echo "SSDISKDB_VERSION=$SSDISKDB_VERSION" >>.env.new
    mv .env.new .env
  fi
  if [ "${SSDISKDB_NO_PULL:-}" != 1 ]; then docker compose -f .docker-compose.new pull || die "cannot download the image"; fi

  # 0.5: a clone of the repository that builds its own image and keeps the data in ./ssdb-local-db.
  old=''
  if [ -f docker-compose.yml ] && grep -q 'dockerfile: Dockerfile$' docker-compose.yml; then
    old=1
    if [ -f docker-compose.override.yml ]; then
      die "move your settings out of $dir/docker-compose.override.yml first: 1.0 needs that file for the data folder. Nothing was changed"
    fi
    say "Found SSDiskDB 0.5 in $dir."
    docker compose stop
    if [ -d ssdb-local-db ]; then
      backup="ssdb-pre-1.0-$(date +%Y%m%d-%H%M%S)"
      # Through a container, because the files belong to root.
      docker compose -f .docker-compose.new run --rm --no-deps -T -v "$dir:/host" --entrypoint cp ssdiskdb -Rp /host/ssdb-local-db "/host/$backup" ||
        die "cannot copy the data. Nothing was changed; start 0.5 again with: docker compose start"
      say "Copied its data to $dir/$backup"
    fi
    mv docker-compose.yml docker-compose.0.5.yml
    cat >docker-compose.override.yml <<'YAML'
# Written by docker-install.sh: 1.0 goes on with the data folder of 0.5.
services:
  ssdiskdb:
    volumes:
      - ./ssdb-local-db:/data/ssdb-local-db
YAML
  fi
  mv .docker-compose.new docker-compose.yml

  docker compose up -d --wait || { docker compose logs --tail 30; die "SSDiskDB did not start"; }
  say "" "SSDiskDB runs in Docker, in $dir." "  Dashboard  http://localhost:8970" \
    "  gRPC       localhost:8972" "  HTTP       localhost:8971"
  link=$(docker compose logs --no-log-prefix 2>/dev/null | sed -n 's/^.*setup token: \([^ ]*\).*$/\1/p' | tail -n 1)
  if [ -n "$link" ]; then say "" "Create your admin account (works once):" "  http://localhost:8970/setup?token=$link"; fi
  say "" "Your first app:  cd $dir && docker compose exec -u ssdiskdb ssdiskdb ssdiskdb setup" \
    "Upgrade:         run this again"
  if [ -n "$old" ]; then
    say "Back to 0.5:     cd $dir && docker compose down && rm docker-compose.override.yml && mv docker-compose.0.5.yml docker-compose.yml && docker compose up -d --build"
  fi
}

# The last line, so that a download cut short runs nothing.
main "$@"
