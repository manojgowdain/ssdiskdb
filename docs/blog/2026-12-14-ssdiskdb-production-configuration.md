---
slug: ssdiskdb-production-configuration
title: "Configuring SSDiskDB for Production: A Checklist"
description: "A production checklist for SSDiskDB: durability, cache sizing, TLS, accounts and API keys, backups, health checks, Prometheus metrics and safe shutdown."
keywords: ["SSDiskDB production", "Node.js database production checklist", "configure SSDiskDB", "database durability fsync Node.js", "Prometheus metrics key-value database"]
tags: [operations]
authors: [ssdiskdb]
date: 2026-12-14
---

SSDiskDB's defaults are chosen for development: no TLS, no cache, asynchronous durability. Production needs a few deliberate choices. This checklist goes through each one with the setting that implements it.

<!-- truncate -->

## 1. Choose the durability you need {#durability}

| Setting | Survives process crash | Survives OS crash / power loss | Cost |
| --- | --- | --- | --- |
| `storage: { durability: "async" }` (default) | Yes | Recent writes may be lost | Fastest |
| `storage: { durability: "sync" }` | Yes | Yes (if the disk honours flushes) | fsync per write |

For a cache, `async` is usually right. For data you cannot rebuild, use `sync` (`ssdiskdb start --durability sync`).

## 2. Size the cache {#cache}

Start without it, then enable it with an entry and byte budget and watch the hit ratio:

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB({
  storagePath: "./data",
  storage: { durability: "sync", minFreeBytes: 1024 ** 3 },               // alert below 1 GiB free
  cache: { enabled: true, maxEntries: 100_000, maxBytes: 256 * 1024 ** 2, policy: "lfu" }
});
const health = await db.health();
console.log(health.checks.storage.ok, health.checks.ttl.ok, (await db.info()).durability);
await db.close();
```

```text output
true true sync
```

## 3. Lock down access {#security}

- Create the admin account (`ssdiskdb credentials …`); there is no default login.
- Register each application (`ssdiskdb server add app-name`) and give it only its API key.
- Serve TLS: `--tls-key key.pem --tls-cert cert.pem` (dashboard and gRPC).
- Keep the Redis listener on `127.0.0.1`, or give it `--resp-password` and TLS.
- Firewall everything except the ports applications need.

## 4. Back up {#backups}

`--backup-dir /var/backups/ssdiskdb --backup-interval 360 --backup-keep 14` with `SSDISKDB_BACKUP_PASSPHRASE` set; copy the files off the host. See [backups](/blog/backup-and-restore-ssdiskdb/).

## 5. Monitor {#monitoring}

- **Liveness/readiness:** `GET /health` returns 503 when storage fails.
- **Metrics:** set `SSDISKDB_METRICS_TOKEN` and scrape `GET /metrics` with Prometheus: per-operation p50/p95/p99, errors, cache hit ratio, disk usage and free space.
- **Integrity:** run `ssdiskdb check` after incidents; `check --repair` rebuilds index rows.

## 6. Shut down cleanly {#shutdown}

`ssdiskdb start` closes the database on `SIGINT`/`SIGTERM`. In an embedded app, call `await db.close()` from your own shutdown handler.

## Limitations and considerations {#limitations}

Single node: availability depends on one machine, so recovery is a restore, not a failover. Plan for the restore time of your data size.

## FAQ {#faq}

### Should the database be on a network disk?

Prefer local SSD/NVMe; network block storage works but adds latency to every uncached read.

### Can I put it into read-only mode during maintenance?

Yes: `ssdiskdb readonly on --path …` on a running server, or `storage: { readOnly: true }` at start.

## Related {#related}

- [Run SSDiskDB on a VPS](/blog/run-ssdiskdb-on-a-vps/)
- [Monitoring with Prometheus](/blog/monitor-ssdiskdb-with-prometheus/)
- [Storage and durability](/architecture/storage-durability/)
- [Security](/security/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
