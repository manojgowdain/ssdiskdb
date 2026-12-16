#!/usr/bin/env sh
# Runs the conformance suites against a server. See conformance/run.mjs for the inputs.
#   SSDISKDB_URL=ssdiskdb://<key>@host:8971/<id> SSDISKDB_API_KEY=<key> conformance/run.sh
#   conformance/run.sh --local
set -e
exec node "$(dirname "$0")/run.mjs" "$@"
