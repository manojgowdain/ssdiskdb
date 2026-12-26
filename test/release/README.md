# Release test: the published 1.0.0

Tests what users download: the Docker Hub image `manoj20002/ssdiskdb:1.0.0` and the published
Node (npm), Python (PyPI) and Go clients. Nothing here uses the code in this repository.

```bash
cd ssdiskdb && docker compose -p ssdb-release up -d && cd ..
CLI="docker exec -u ssdiskdb ssdb-release-ssdiskdb-1 ssdiskdb"
$CLI setup node-app --yes          # prints the app's key and the dashboard password, once
$CLI server add python-app; $CLI server add go-app
# .env: NODE_KEY=…  PYTHON_KEY=…  GO_KEY=…   (ignored by git)
(cd node && npm ci); (cd python && python -m venv .venv && .venv/Scripts/pip install ssdiskdb==1.0.0)
node run.mjs      # the three clients, over gRPC and HTTP
node cli.mjs      # CLI, app permissions, backup and restore, restart, kill (restarts the test server)
node redis.mjs    # MULTI/EXEC, WATCH and pub/sub over the Redis port, in a throwaway container
```

## Result, 2026-12-27

| Part | Passed |
|---|---|
| Node, gRPC and HTTP | 26 of 26, twice |
| Python, gRPC and HTTP | 24 of 24, twice |
| Go, gRPC and HTTP | 24 of 24, twice |
| CLI, backups, restart, kill | 12 of 13 |
| Redis port | 6 of 6 |
| Dashboard in Chrome | all 14 pages open; publish, save a key, run `get`, back up, open a queue work |

Problems found in 1.0.0, all three fixed in the source on 2026-12-27 (the published image still has them):

1. **Backups leave out queues, locks and consumer groups.** `backup.rs` keeps only the kinds in
   `DATA_PREFIXES` (`keys.rs`), and `q:`, `lk:`, `le:` and `xg:` records are not in it. A restore removes
   them: 4 waiting jobs became 0. `export` leaves queues out too, and `check` counts them as `unknownKeys`.
   This is the failing test in `cli.mjs`; it passes once the image has the fix.
2. The dashboard's audit log records every POST as "Changed operations", also when a page only reads.
3. The dashboard's Pub/Sub page says HTTP and gRPC clients can't publish. They can.
