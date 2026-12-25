#!/usr/bin/env bash
# Puts the 1.0 installers and Docker files in the places people use (steps 14.5 and 14.7).
# Until the release those places install 0.5, and people run them from the live site and
# from main, so run this only when v1.0.0 and its image are published:
#   bash deploy/prepare-release.sh
# Then commit, push and deploy the docs.
set -euo pipefail
cd "$(dirname "$0")/.."
cp deploy/install/install.sh deploy/install/install.ps1 deploy/install/docker-install.sh docs/static/
# The newest 1.x image; the file on the site has nothing to build from.
sed 's/:-1\.0\.0-dev}/:-1}/; 1s/^#.*/# SSDiskDB 1.x from Docker Hub:   docker compose up -d/' docker/docker-compose.yml >docker-compose.yml
sed '/^    build:/,/^      dockerfile:/d; /^# Build it here instead/d' docker-compose.yml >docs/static/docker-compose.yml
sed -i.bak 's/context: \.\.$/context: ./' docker-compose.yml && rm docker-compose.yml.bak
cp docker-compose.yml docker/docker-compose.yml
sed -i.bak 's/context: \.$/context: ../' docker/docker-compose.yml && rm docker/docker-compose.yml.bak
cp docker/Dockerfile Dockerfile
cp docker/Dockerfile.dockerignore .dockerignore
echo "Changed:"; git status --short -- docs/static Dockerfile docker-compose.yml docker .dockerignore
