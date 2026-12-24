---
slug: monitor-ssdiskdb-with-prometheus
title: "Monitoring SSDiskDB with Prometheus and Health Checks"
description: "Monitor SSDiskDB in production: per-operation p50, p95 and p99 latency, errors and cache hit ratio, the Prometheus /metrics endpoint and useful alerts."
keywords: ["Prometheus database metrics", "Node.js database monitoring", "p99 latency key-value store", "SSDiskDB health check", "cache hit ratio monitoring"]
tags: [operations]
authors: [ssdiskdb]
date: 2026-12-14
---

You cannot tune what you cannot see. SSDiskDB measures every operation's latency, counts errors and cache hits, and exposes it all in-process and in Prometheus format, plus a health check for load balancers.

<!-- truncate -->

## What is measured {#how}

- Per operation: call count, mean, p50, p95, p99 and max latency, and errors.
- Totals: reads, writes, deletes, expired keys, bytes, cache hits and misses, TTL cleanup runs.
- State: disk usage of the database folder, free space, cache entries/bytes/evictions, read-only flag, open Redis-protocol connections, unsupported Redis commands clients sent.

Latency histograms have fixed log-scale buckets, so percentiles are accurate to roughly ±19% and measuring costs about half a microsecond per call.

## In-process {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
for (let i = 0; i < 100; i++) await db.set(`k${i}`, i);
for (let i = 0; i < 100; i++) await db.get(`k${i}`);
const stats = await db.stats();
console.log(Object.keys(stats.operations));
console.log(stats.operations.get.count, typeof stats.operations.get.p99Ms, stats.errors);
const text = await db.metricsText();
console.log(text.includes('ssdiskdb_operation_duration_seconds_count{operation="set"} 100'));
await db.close();
```

```text output
[ 'get', 'set' ]
100 number 0
true
```

## Prometheus {#prometheus}

Set a token and scrape the dashboard server:

```bash
SSDISKDB_METRICS_TOKEN=$(openssl rand -hex 24) npx ssdiskdb start --path ./data
```

```yaml
scrape_configs:
  - job_name: ssdiskdb
    scheme: https
    authorization: { credentials: "<the token>" }
    static_configs: [{ targets: ["db.example.com:8971"] }]
```

Useful alerts:

| Alert | Expression idea |
| --- | --- |
| Slow reads | p99 of `ssdiskdb_operation_duration_seconds{operation="get"}` above your budget |
| Errors | `rate(ssdiskdb_errors_total[5m]) > 0` |
| Disk filling | `ssdiskdb_disk_free_bytes` below a threshold |
| Cache not helping | `ssdiskdb_cache_hit_ratio` dropping after a deploy |
| Read-only | `ssdiskdb_read_only == 1` |

## Health checks {#health}

`GET /health` answers `{"status":"ok"}` (or `degraded`), and HTTP 503 with `error` when storage fails: a good target for load balancers and Docker `HEALTHCHECK`. `npx ssdiskdb health` prints the details and exits non-zero unless healthy.

## Limitations and considerations {#limitations}

Metrics are per process and reset on restart; Prometheus keeps the history. They are not split by remote namespace.

## FAQ {#faq}

### Is `/metrics` public?

No. It needs the bearer token or a signed-in admin session.

### Where do I see LevelDB compaction statistics?

`npx ssdiskdb info` includes LevelDB's own statistics table and files per level.

## Related {#related}

- [Monitoring documentation](/monitoring/)
- [Production configuration](/blog/ssdiskdb-production-configuration/)
- [Performance](/performance/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
