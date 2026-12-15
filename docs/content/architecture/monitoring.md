---
title: "Monitoring SSDiskDB: Metrics and Prometheus"
description: "Monitor SSDiskDB with per-operation p50/p95/p99 latency, error counts, cache hit ratio, disk usage, LevelDB statistics, health checks and Prometheus /metrics."
keywords: ["SSDiskDB monitoring","Prometheus metrics key-value database","p99 latency Node.js database","SSDiskDB health endpoint","LevelDB compaction statistics","which metrics does SSDiskDB expose"]
slug: /monitoring/
sidebar_position: 2
---

## Statistics {#stats}

```js
const stats = await db.stats();
stats.operations.get;      // { count, meanMs, p50Ms, p95Ms, p99Ms, maxMs, errors }
stats.readLatency.p99Ms;   // all read operations
stats.writeLatency.p99Ms;  // all write operations
stats.errors;              // failed operations
stats.cacheHits / (stats.cacheHits + stats.cacheMisses);
stats.activeConnections;   // open Redis-protocol connections
stats.unsupportedCommands; // Redis commands clients sent that SSDiskDB lacks
```

Every client-visible operation is timed once (internal calls such as `hexists` → `hget` are not counted twice) into fixed log-linear histograms; percentiles are accurate to the bucket width (about ±19%). The cost is about 0.5 µs per call.

`db.info()` / `npx ssdiskdb info` adds disk usage of the database folder, free space on its volume, cache statistics, durability and read-only state, scheduled-backup status, LevelDB memory use, files per level and LevelDB's compaction statistics, and (with `--count-keys`) the number of keys.

## How much space is used {#space}

Two places answer "how big is the database, and what takes the space?":

- The dashboard's **Storage** page: space on the disk, files on disk by kind, size by type and by namespace, the largest keys, records by time to expiry, and health checks. See [Storage in the dashboard guide](/dashboard/#storage).
- `ssdiskdb usage` in a terminal. It is carried out by the running server when there is one, and `--top <n>` sets how many of the largest keys to list (10 by default):

```bash
ssdiskdb usage --path ./data --top 3
```

From a small test database (the folder name is shortened):

```text
Storage used by ./data

  On disk                        141.5 KB
    data files                        0 B
    write-ahead log                 824 B
    accounts and settings        140.6 KB
    other                            66 B
  Keys and values, uncompressed     177 B
  Indexes, uncompressed             121 B

By type
  type    keys  size  share
  hash       1  70 B    40%
  string     2  58 B    33%
  list       1  49 B    28%

Largest keys
  key             type  size
  profile:1       hash  70 B
  queue:emails    list  49 B
  session:abc   string  34 B

Records by time left
  under 1 hour   3
  1 to 24 hours  0
  1 to 7 days    0
  over 7 days    0
  never expires  2
```

"On disk" is the real size of the folder. "Keys and values, uncompressed" is what the data adds up to before LevelDB compresses it, so the two differ; deleted and overwritten data also keeps taking space on disk until LevelDB compacts its files (`ssdiskdb compact`, or **Compact** on the Storage page). A "By namespace" table appears when more than one namespace holds data. Each hash field and sorted-set member counts as one record in "Records by time left", because each can expire on its own. On a very large database the count stops early and the output says the figures are lower bounds. `--json` prints the full report.

## Prometheus {#prometheus}

The dashboard server exposes `GET /metrics` in the Prometheus text format. It requires either a signed-in admin session or `Authorization: Bearer <token>` where the token is set in `SSDISKDB_METRICS_TOKEN`:

```yaml
scrape_configs:
  - job_name: ssdiskdb
    authorization: { credentials: "<SSDISKDB_METRICS_TOKEN>" }
    static_configs: [{ targets: ["db-host:8971"] }]
```

Metrics include `ssdiskdb_operation_duration_seconds` (histogram per operation), `ssdiskdb_operation_errors_total`, read/write/delete/expiry counters, `ssdiskdb_cache_hit_ratio`, cache entries/bytes/evictions, `ssdiskdb_disk_usage_bytes`, `ssdiskdb_disk_free_bytes`, TTL cleanup counters, `ssdiskdb_active_connections`, `ssdiskdb_read_only` and `ssdiskdb_resp_unsupported_commands_total`.

## Health {#health}

`GET /health` (public, no details) answers `{"status":"ok"|"degraded"|"error"}`, with HTTP 503 only for `error`. `npx ssdiskdb health` prints the full report (storage, disk space, TTL worker, writability) and exits non-zero unless the status is `ok`. See [storage and durability](/architecture/storage-durability/#health).

## Limitations {#limitations}

Metrics are per process and not split by remote namespace. There is no tracing or persistent audit log yet.

## Related documentation {#related}

- [Storage, durability and integrity](/architecture/storage-durability/)
- [Performance](/performance/)
- [Dashboard](/dashboard/)
- [CLI reference](/cli/#maintenance)
