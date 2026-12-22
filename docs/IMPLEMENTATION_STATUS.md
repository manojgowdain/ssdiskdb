# Implementation Status

SSDiskDB is a disk-first key-value database built on LevelDB with a native
Node.js API (recommended), gRPC, HTTP RPC, a dashboard, a CLI and a
Redis-compatible RESP2 listener. The plan and the reasoning behind it are in
[PRODUCTION_ROADMAP.md](PRODUCTION_ROADMAP.md).

## Status by subsystem (0.5)

| Subsystem | Status | Notes |
|---|---|---|
| Strings, keys, counters | Implemented | Type-aware key commands; `scanKeys` cursor listing. |
| Hashes | Implemented | Record per field; atomic `hmset`; single-read `hmget`. |
| Sorted sets | Implemented | Score index; rank, score and reverse ranges; `zincrby`; `zremrangebyscore`; `zcount`. No lexicographic ranges or set algebra. |
| Lists, sets, streams, JSON, geo, pf | Partial | One record per key (rewritten on change); no blocking commands, consumer groups or full JSONPath. |
| TTL | Implemented | Any type; ordered index; lazy + background expiry. |
| Transactions | Implemented (scoped) | `atomic()` / `cas()`: all-or-nothing, locked, strings and hash fields. MULTI/EXEC remains non-atomic. |
| Cache | Implemented | LRU/LFU, entries + bytes, negative entries, second-hit admission, warm-up, invalidation, stats, stampede coalescing. Per-namespace limits: not yet. |
| Backup / restore | Implemented | Snapshot backups, gzip, AES-256-GCM, SHA-256 + GCM verification, replace/merge restore, schedule + retention, JSON Lines export/import. Incremental: not feasible on the current binding. |
| Storage management | Implemented | Durability modes, read-only mode, health, integrity check + repair, LevelDB repair, compaction, tuning options, disk statistics. Namespace quotas: not yet. |
| Monitoring | Implemented | Per-operation p50/p95/p99, errors, cache ratio, disk usage, LevelDB stats, RESP connections, unsupported RESP commands, Prometheus `/metrics`. |
| Native class API | Implemented | `new SSDiskDB()` with lazy open; `connect()` unchanged. |
| RESP2 / Redis clients | Implemented (subset) | Tested with node-redis 5: HELLO, CLIENT, INFO, SCAN family, per-connection MULTI/EXEC, binary-safe values. No WATCH, RESP3, Lua, subscriptions, streams. |
| Redis migration | Implemented | `migrate commands`, `migrate redis` (dry run, conflicts, retries, TTLs, binary values, reports), `migrate verify`. Tested against SSDiskDB-as-source and a scripted fake Redis, not a real Redis server. |
| gRPC / HTTP RPC | Implemented | Whole data catalog; maintenance operations deliberately not exposed. |
| Authentication | Partial | No default credentials, setup token, scrypt, login throttling, roles, per-server API keys, key reissue/block. Missing: hashed API keys, per-key permissions, audit log, TLS-required mode. |
| Replication, cluster | Not implemented | Design only. |
| SDKs for other languages, MCP, ORM | Out of scope | Not planned in this roadmap. |

## Verification

```powershell
cd legacy/node-0.x
npm ci
npm run build
npm run typecheck
npm test            # 209 tests, including node-redis compatibility and migration
node benchmark/phase1.cjs
```

The dashboard UI suite (`npm run test:dashboard`) was not changed in 0.5.

## Next (Phase 2)

1. Hashed API keys with migration, per-key permission scopes, audit log.
2. TLS-required mode and `ssdiskdb+https://` URIs; CIDR allowlists.
3. Per-namespace cache limits and storage quotas.
4. Dashboard pages for backups and health.
