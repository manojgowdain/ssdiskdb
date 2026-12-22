# SSDiskDB Architecture

**Persistent Storage. Intelligent Caching.** SSDiskDB is a disk-first key-value
database built on LevelDB. LevelDB is the authoritative store; every transport
and the Redis-compatible listener translate into the same native operations.

```text
Clients
  ├─ Native API: new SSDiskDB() / connect()          (embedded, recommended)
  ├─ gRPC (typed RPCs + generic Call)                ─┐
  ├─ HTTP RPC (/api/rpc) and dashboard               ─┤ API key → namespace
  ├─ RESP2 listener (Redis clients)                  ─┘ (local database only)
  └─ CLI → loopback control channel (token from the folder's SQLite file)
                       │
          operation catalog + service layer (allowlist, read-only, confirmations)
                       │
DatabaseCore (legacy/node-0.x/core/index.ts)
  ├─ instrumentation: one wrapper per catalog operation (read-only/maintenance
  │    rejection, MULTI queueing, latency histograms); nested calls run on an
  │    "inner view" and are not measured twice
  ├─ per-key promise locks; sorted multi-key lock acquisition
  ├─ RecordCache (core/cache.ts): LRU | LFU, entry + byte bounds, negative
  │    entries, second-hit admission; invalidated under the key lock on write
  ├─ data model: strings, hashes (record per field), sorted sets (record per
  │    member + score index), lists/sets/streams/JSON/geo/pf (record per key)
  ├─ atomic(): checks → in-memory apply → one LevelDB WriteBatch
  ├─ TTLEngine (core/ttl.ts): ordered ttl/ index, bounded background cleanup,
  │    companion-row cleanup (sorted-set index)
  ├─ BackupEngine (core/backup.ts): snapshot iterator → gzip → AES-256-GCM
  ├─ storage runtime (core/storage.ts): durability wrapper (sync), read-only,
  │    disk statistics
  └─ Metrics (core/metrics.ts): counters, log-linear latency histograms, Prometheus text
                       │
LevelDB (classic-level)                     SQLite (better-sqlite3)
data, ttl/ index, zs: index, format markers  accounts, API keys, sessions, control endpoint
```

## Key layout

| Rows | Key | Value |
| --- | --- | --- |
| String / list / set / stream / JSON / geo / pf | `<kind>:<name>` | record envelope |
| Hash field | `h:<escaped name>:<field>` | record envelope |
| Sorted-set member | `z:<escaped name>:<member>` | record envelope (score) |
| Sorted-set score index | `zs:<escaped name>:<16 hex score>:<member>` | envelope with the member's expiry |
| TTL index | `ttl/<19-digit ms>/<full key>` | empty |
| Format markers | `config:format:*` | timestamp |

Record envelope: `[flag][expiresAt u64?][payload]`; payload `0x00`+JSON or
`0x01`+raw bytes. Scores are IEEE-754 doubles mapped so byte order equals numeric
order. Remote callers' names start with `client:<encoded server id>:`.

Derived rows (`ttl/`, `zs:`) are written in the same batch as the record they
describe, never backed up, and rebuilt on restore or by
`checkIntegrity({ repair: true })`.

## Consistency and durability

- Single-key operations hold the key's lock; `atomic()`, `mset()`, `batch()`,
  `hmset()`, `rename()` and `zremrangebyscore()` lock every key and commit one batch.
- MULTI/EXEC queues and runs sequentially; it is not atomic.
- `storage.durability: "async"` survives process crashes; `"sync"` fsyncs every
  write and survives OS crashes and power loss (disk permitting). Batches are
  all-or-nothing after recovery in both modes.
- Backups read one LevelDB iterator (one snapshot).
- One process owns a folder (LevelDB lock). Other processes use a transport or
  the CLI control channel.

## Modules

| Path | Responsibility |
| --- | --- |
| `legacy/node-0.x/core/index.ts` | DatabaseCore, `SSDiskDB` class, `connect()`, migrations, HTTP client |
| `legacy/node-0.x/core/keys.ts`, `codec.ts` | Key encodings, score index, record envelope |
| `legacy/node-0.x/core/cache.ts`, `ttl.ts`, `metrics.ts`, `storage.ts`, `backup.ts` | Engine components above |
| `legacy/node-0.x/core/operation-catalog.ts`, `service.ts` | Data catalog, maintenance list, dispatch |
| `legacy/node-0.x/core/namespace.ts` | Scoped client for remote callers (fails closed for unmapped operations) |
| `legacy/node-0.x/core/resp/commands.ts`, `server.ts`, `client.ts` | Redis command layer, RESP2 listener, RESP client |
| `legacy/node-0.x/core/migrate/redis.ts` | Redis migration, verification, command analysis |
| `legacy/node-0.x/core/grpc/` | gRPC server and client |
| `legacy/node-0.x/core/control.ts` | Loopback CLI control channel |
| `legacy/node-0.x/dashboard/` | Dashboard server (HTTP RPC, `/health`, `/metrics`) and React UI |
| `legacy/node-0.x/cli/index.ts` | `ssdiskdb` CLI |

## Constraints

- Single node; replication and sharding are designed in
  [DISTRIBUTED_ARCHITECTURE.md](DISTRIBUTED_ARCHITECTURE.md), not implemented.
- Collections stored as one record per key are rewritten on every change.
- Redis RDB/AOF files cannot be read; use `ssdiskdb migrate redis`.
