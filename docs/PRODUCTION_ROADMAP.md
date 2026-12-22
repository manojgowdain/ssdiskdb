# SSDiskDB production roadmap

**Persistent Storage. Intelligent Caching.**

This document has five parts: an audit of what SSDiskDB already does (verified against the
source in `legacy/node-0.x/` at 0.4.1), a report of what is missing, the proposed architecture, a
prioritized implementation plan, and a breaking-change assessment. The design for
replication and sharding is in [DISTRIBUTED_ARCHITECTURE.md](./DISTRIBUTED_ARCHITECTURE.md).

---

## 1. Existing feature audit (0.4.1)

| Area | What exists (source) | Notes |
| --- | --- | --- |
| Storage | `level@10` (classic-level, LevelDB) opened by `connect()` in `core/index.ts` | One process owns the folder (LevelDB lock). |
| Key encoding | `core/keys.ts`: `s:`, `l:`, `st:`, `pf:`, `geo:`, `x:`, `json:` one record per key; `h:<esc name>:<field>`, `z:<esc name>:<member>` one record per field/member; `ttl/<19-digit ms>/<fullKey>` expiry index; `config:format:*` migration markers | Names in `h`/`z` keys have `%` and `:` escaped. |
| Record codec | `core/codec.ts`: `[flag][expiresAt u64?][payload]`; legacy raw JSON still readable | Payload: `0x00`+JSON or `0x01`+raw bytes (Buffers). |
| Configuration | `core/config-store.ts`: SQLite (`better-sqlite3`) for admin, sub-accounts, allowed servers + API keys, sessions, control endpoint | Separate from LevelDB so the CLI can use it while a server runs. |
| Concurrency | Per-key promise lock (`withKeyLock`), sorted multi-key locks (`withKeyLocks`) | In-process only (LevelDB is single-process anyway). |
| Strings | get/set (NX/XX/KEEPTTL/GET), setnx, getset, append, strlen, mget, mset, msetnx, mdelete, incr/decr/incrby/decrby | `incr*` are atomic per key. |
| Batches | `batch([{set|delete}])`: one LevelDB write batch, strings only | Atomic. |
| MULTI/EXEC | Queues every catalog write; WATCH on string keys | **Not atomic**: queued ops run one by one; no rollback on failure. Not available over HTTP/gRPC. |
| Hashes | hset, hget, hdel, **hgetall, hmget, hmset, hlen, hexists, hincrby, hkeys, hvals already exist** | hmset loops hset (not atomic); hmget = N locked reads; hlen/hkeys decode every value. |
| Sorted sets | zset (=ZADD), zget, zdel, zrem, **zrange, zrank, zscore, zcard already exist** | Every range op loads the whole set and sorts it in memory. Ties sort by `localeCompare`. `zrem` leaves the TTL index row. |
| Lists, sets, HLL-like exact sets, geo, streams, JSON | One record per key, rewritten on change | O(n) per write for large values; fine for small/medium values. |
| TTL | Expiry in the record envelope + ordered `ttl/` index; lazy expiry on read; one background worker with bounded batches (`core/ttl.ts`) | Correct; no per-key timers. |
| Cache | `core/cache.ts`: LRU by entry count, off by default, only consulted by `get()` | `hget`/`zget` fill the cache but never read it. Concurrent misses on one key are already coalesced by the key lock. |
| Metrics | `core/metrics.ts`: counters (reads, writes, deletes, expired, cache hit/miss, bytes, TTL runs) | No latency, percentiles, errors, disk usage, or Prometheus. `activeConnections` is always 0. |
| Transports | HTTP RPC (`/api/rpc`, dashboard server), gRPC (`Call` generic + typed RPCs), RESP2 (subset), loopback CLI control channel | All go through `core/service.ts` + the operation catalog, except RESP which maps commands by hand. |
| Namespaces | `core/namespace.ts`: remote callers get a `client:<id>:` scoped proxy | **Unknown properties fall through to the unscoped database** — every new operation must be added there. |
| Auth | Dashboard admin + junior/senior sub-accounts, scrypt passwords, sessions in SQLite, login throttle, first-run setup token (no default credentials), API key per allowed server, key reissue, block/unblock | API keys stored in plaintext in SQLite; no per-key permissions; no audit log; `ssdiskdb://` URIs always use plain `http://`. |
| TLS | Dashboard/HTTP RPC + gRPC (`--tls-key/--tls-cert`); RESP requires TLS + password on non-loopback | Remote dashboard/HTTP do not *require* TLS. |
| CLI | start, credentials, server, subaccount, db methods/call, ttl/expire/persist | No backup, info, health, scan, export/import. |
| Dashboard | React UI (overview, keys, operations, pub/sub, servers, accounts) | `/health` is a liveness stub. |
| Tests | 152 node:test cases (`npm test`), dashboard vitest suite | All passing at audit time. |
| Benchmarks | `benchmark/local.cjs`, `benchmark/grpc.cjs` | |

## 2. Missing feature report

Status key: **P1** = this phase, **P2/P3** = later phase, **N/F** = not feasible on the current engine (explained).

### A. Backup and recovery
| Feature | Status |
| --- | --- |
| Full backup (consistent point-in-time) | P1 — LevelDB iterator snapshot, never copies live files |
| Compression (gzip) | P1 |
| Encryption (AES-256-GCM, scrypt-derived key) | P1 |
| Integrity verification (SHA-256 + GCM tag + record count) | P1 |
| Restore (replace / merge) | P1 |
| Export / import (readable JSON Lines) | P1 |
| Scheduled backups + retention (count, age) | P1 |
| Recovery after abnormal shutdown | LevelDB WAL replay already happens on open; P1 adds `repair` and integrity check |
| Incremental backup | **N/F now**: classic-level does not expose LevelDB sequence numbers or the WAL, so there is no safe change feed. Needs the replication change log (see distributed design), then P3. |

### B. Transactions
| Feature | Status |
| --- | --- |
| Atomic multi-key batch with conditions (`atomic`) | P1 |
| Compare-and-set (`cas`) | P1 |
| Conditional writes (exists / not exists / equals) | P1 |
| Atomic incr/decr | exists |
| Rollback | P1 in the sense of all-or-nothing `atomic`; MULTI/EXEC stays non-atomic and is documented as such |

### C/D. Hashes and sorted sets
Existing hash methods are kept; P1 makes `hmset` atomic, `hmget` a single read, and `hlen`/`hkeys`/`hexists` cheaper.
Sorted sets: P1 adds a score index and `zrevrange`, `zrangebyscore`, `zrevrangebyscore`, `zrevrank`, `zincrby`, `zremrangebyscore`, `zcount`, and `withScores`.

### E. Cache
| Feature | Status |
| --- | --- |
| LRU, LFU | P1 |
| Max memory (bytes) | P1 |
| Hit/miss/eviction stats | P1 |
| Warm-up / preload by prefix | P1 |
| Negative caching | P1 (opt-in) |
| Stampede protection | exists (per-key lock coalesces misses); P1 adds a test |
| Invalidation API | P1 |
| Admission policy (second-hit) | P1 |
| Per-namespace limits | P2 |

### F. Monitoring
P1: latency histograms with p50/p95/p99 per operation, error counts, disk usage, LevelDB properties, cache stats, RESP connection count, Prometheus `/metrics`.

### G. Storage engine
P1: durability (`sync`), health check, integrity check (+ index repair), disk free space, `repair` (LevelDB `RepairDB`), compaction trigger, LevelDB tuning options, read-only mode.
P2: namespace quotas (needs persistent per-namespace byte counters), format/version registry beyond the current migration markers.

### H. Security
P2 (next phase, designed here): hashed API keys, per-key permissions (read/write/delete/admin), audit log, TLS-required mode for remote transports, `ssdiskdb+https://` URIs, CIDR allowlists. Already present: no default credentials, setup token, login throttle, key reissue, block.

### I. Developer experience
P1: CLI `backup`, `restore`, `verify`, `export`, `import`, `info`, `health`, `check`, `repair`, `compact`, `scan`; typings for every new method.
Out of scope for this roadmap: Python, Go and Rust SDKs, an MCP server and ORM integrations. They are not planned and no placeholder code or documentation exists for them. The gRPC proto and HTTP RPC stay the supported integration surface for other languages.

## 3. Proposed architecture (P1)

```
 transports: embedded API · HTTP RPC · gRPC · RESP2 · CLI control channel
                 │ operation catalog + service layer (permission, read-only)
                 ▼
      DatabaseCore ── instrumentation (AsyncLocalStorage; outermost call only)
        │  per-key locks
        ├── RecordCache (LRU | LFU, entry + byte bounds, negative entries)
        ├── data model ── strings / hashes / sorted sets (+ score index) / …
        ├── AtomicEngine (checks → in-memory apply → one WriteBatch)
        ├── TTLEngine (ordered ttl/ index, companion-key cleanup)
        ├── BackupEngine (snapshot iterator → gzip → AES-GCM → file + trailer)
        └── DurableLevel (wraps LevelDB writes with sync when configured)
                 ▼
             LevelDB (authoritative)          SQLite (accounts, keys, sessions)
```

Key decisions:

* **Sorted-set score index.** New key family `zs:<esc name>:<sortable score>:<member>`. The score is
  an IEEE-754 double mapped to 16 hex digits whose byte order equals numeric order. The index value
  is a record envelope carrying the member's expiry, so range scans skip expired members without
  a second read. Range queries walk the index in order (or in reverse) and stop at the bound.
  Index rows are written in the same batch as the member record. Existing databases are indexed
  once on open (marker `config:format:zset_index_v1`).
* **Atomic operations.** `atomic({ checks, operations })` locks every involved key, reads them in one
  `getMany`, evaluates checks, applies operations to an in-memory view (so `incr` after `set` on the
  same key composes), then commits one LevelDB `WriteBatch`. Any failure before the commit leaves
  nothing written.
* **Backups** read through one LevelDB iterator, which LevelDB pins to a snapshot at creation, so a
  backup is a consistent point in time while writes continue. Derived keys (`ttl/`, `zs:`) are not
  stored; restore rebuilds them.
* **Durability** is enforced in one place: a wrapper around the LevelDB handle that adds
  `{ sync: true }` to every write when `storage.durability = "sync"`.

## 4. Prioritized implementation plan

| Phase | Scope |
| --- | --- |
| **1 (done, 0.5.0)** | Native `SSDiskDB` class; Redis client compatibility (handshake, SCAN, MULTI, binary-safe) and `ssdiskdb migrate`; positioning; storage management (durability, read-only, health, integrity, repair, compact, tuning); monitoring (latency percentiles, errors, Prometheus); sorted-set index + new zset ops; hash fixes; `atomic`/`cas`; cache (LFU, bytes, negative, admission, warm-up, stats); backup/restore/verify/export/import/schedule/retention; CLI commands; RESP commands for the new ops; tests, benchmarks, docs. |
| 2 | Security hardening: hashed API keys with migration, per-key permission scopes, audit log (append-only file + SQLite index), `requireTls`, `ssdiskdb+https://`, CIDR allowlist; per-namespace cache limits and storage quotas; dashboard pages for backups/health. |
| 3 | Replication change log, then incremental backups and primary–replica replication (see distributed design). |

## 5. Breaking-change assessment

| Change | Impact | Mitigation |
| --- | --- | --- |
| Sorted-set ties now order by member bytes (Redis order), not `localeCompare` | Only affects members with equal scores that differ in case or non-ASCII characters | Documented in CHANGELOG |
| New `zs:` key family | A database opened by 0.4.1 after 0.5 will not update the index; returning to 0.5 then serves stale ranges | `ssdiskdb check --repair` (or `db.checkIntegrity({ repair: true })`) rebuilds it; documented in the migration guide |
| `zrem` now also removes the member's TTL index row | None (the row was harmless) | — |
| Default export is the `SSDiskDB` class (with `.connect`) | None for `default.connect()` callers | — |
| RESP `HSET` returns new-field count; non-UTF-8 RESP arguments stored as bytes | Redis clients relying on the old count | Matches Redis |
| `/health` returns 503 when storage fails | Load balancers see real failures | Intended |
| `hmset` is now atomic and cached `hget`/`zget` entries are no longer stored | Behaviour only gets stricter | — |
| New optional constructor parameter on `DatabaseCore` | Additive | — |
| All other additions (methods, options, CLI commands, `/metrics`) | Additive | — |

No existing public method was removed or renamed.
