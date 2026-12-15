# SSDiskDB Documentation Feature Matrix

> **Historical record (pre-0.5).** Several gaps listed here were closed in 0.5 (backups, atomic transactions, sorted-set index, cache policies, monitoring, Redis client support and migration). Current status: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md); plan: [PRODUCTION_ROADMAP.md](PRODUCTION_ROADMAP.md).

Status describes the current repository implementation. It is not a promise of
Redis compatibility or a substitute for testing the workload and transport a
deployment actually uses.

## Status labels

- **Available**: implemented in the local Node.js client.
- **Partial**: a limited subset exists; important semantics or operations are
  absent.
- **Experimental**: implemented, but not safe to treat as a production Redis
  equivalent.
- **Unsupported**: no corresponding feature is implemented.
- **Transport gap**: the local feature exists but is absent from that transport.

## API families and transports

| Feature family | Local Node.js API | HTTP RPC | gRPC | RESP2 |
|---|---|---|---|---|
| String/key operations | Available, with SSDiskDB-specific value and return semantics | Allowlisted data operations use the shared namespace wrapper | Get, set, delete, exists, increment, expire, TTL, persist | Partial command subset |
| Bulk operations and scans | `mget`, `mset`, `msetnx`, `mdelete`, `batch`, `scan`, `streamScan` | Catalog operations use the shared namespace wrapper | `mget`, `mset`, `mdelete`, `batch`, `scan`, `streamScan` | MGET only; no SCAN or MSET |
| Hashes | Basic field operations, including field TTL options | Basic methods exposed through RPC | Hash get, set, and delete | HSET, HGET, HGETALL, HDEL |
| Lists | Push, pop, range, length, and index | Basic methods exposed through RPC and namespaced | Transport gap | Push, pop, range, and length subset |
| Sets | Add, remove, members, membership, cardinality | Basic methods exposed through RPC and namespaced | Transport gap | Add, remove, members, membership, cardinality subset |
| Sorted sets | Basic member/score, range, rank, and cardinality methods | Basic methods exposed through RPC | Get, set, and delete only | Add, remove, range, score, rank, and cardinality subset |
| Bitmap | `setbit`, `getbit`, `bitcount`, `bitop` | Methods exposed; multi-key namespace behavior is not complete | Transport gap | Unsupported |
| Bitfield | Individual-bit operations only; `INCRBY` returns arithmetic output but stores a single bit | Exposed with the same limited behavior | Transport gap | Unsupported |
| HyperLogLog-like | `pf*` stores exact serialized members; size grows with cardinality | Exposed; multi-key namespace behavior is not complete | Transport gap | Unsupported |
| Geospatial | Basic coordinate storage, Haversine distance, radius search | Basic methods exposed | Transport gap | Unsupported |
| Streams | Basic append/range/read; no full ID validation | Basic methods exposed; multi-key namespace behavior is not complete | Transport gap | Unsupported |
| JSON documents | Whole-document storage and simple dot paths | Basic methods exposed | Transport gap | Unsupported |
| Transactions and WATCH | Limited, instance-scoped, sequential, and non-atomic | Explicitly rejected | Unsupported | Unsupported |
| Pub/Sub | In-process only | Explicitly rejected | Unsupported | PUBLISH only; no subscriptions |
| Runtime statistics and administration | Local stats, flush, unpaged key listing, and paginated all-type listing | Stats, scoped flush, and paginated all-type listing | Stats, flush, unpaged get-all-keys, and paginated all-type listing | DBSIZE and FLUSHDB/FLUSHALL |

HTTP RPC data operations now pass through a shared namespace wrapper and a
method allowlist. The server ID is still an application-level namespace, not a
general authorization boundary; it depends on API-key registration and does
not isolate process-wide statistics. The HTTP endpoint is not a generic REST
API. gRPC coverage is defined by [`proto/ssdiskdb.proto`](../proto/ssdiskdb.proto).

## Important method semantics

| Method family | Return and behavior notes |
|---|---|
| Strings | `set` returns 1; `get` returns a decoded value or `undefined`; `del`/`unlink` return 1 even when absent. `setnx` returns 1 or 0. `getset` returns the previous value or `undefined`. TTL units are milliseconds. |
| Bulk | `mget` preserves input order and represents missing values as `undefined`. `mset` returns the number of unique keys written. `mdelete` deduplicates input keys. `batch` supports String set/delete operations and uses a LevelDB batch. |
| Hashes | `hget` returns `undefined` when absent; `hgetall` returns an object; `hmget` preserves field order. `hset` and `hdel` resolve to 1; `hmset` returns fields written. |
| Lists | Push methods return resulting length. Pop/index return `undefined` when absent/out of range; range returns an array; length returns 0 for a missing list. |
| Sets | `sadd` and `srem` return changed-member counts; membership is boolean; missing members return an empty array and cardinality 0. |
| Sorted sets | `zset` and `zdel` resolve to 1; `zrem` returns 0 or 1. Score/rank lookups return `undefined` when absent. Ordering is score ascending, then member name. |
| Advanced structures | `setbit` returns the previous bit. `bitfield` GET/SET return the previous bit; INCRBY stores only a 0/1 result. `pfadd` returns whether any exact member was added; `pfcount` returns exact cardinality. `geoadd` returns newly added members. Stream reads return `{ id, fields }` entries; `xread` includes its supplied starting ID. `jsonset` returns `true`; missing JSON values return `undefined`. |

These method results deliberately differ from Redis command results in several
cases. Wrong collection types and invalid values reject promises with errors;
they are not converted into Redis-equivalent errors across transports.

## Explicitly unsupported

The repository does not provide:

- RESP3, complete RESP2 grammar/command behavior, Redis ACL, or Redis Stack
  compatibility.
- Redis RDB/AOF import, Redis replication, Sentinel, cluster, sharding, or
  automatic failover.
- A supported online backup/restore, snapshot export/import, or corruption
  repair workflow.
- Lua `EVAL`, Redis Functions, Search, TimeSeries, Bloom/Cuckoo filters,
  Count-Min Sketch, Top-K, vector search, or queue/job workers.
- Distributed locks, cross-process Pub/Sub, atomic Redis transactions, or
  blocking stream/list consumers.
- Official Python, Rust, Go, Java, PHP, or .NET SDKs, or an MCP server.
- Prometheus/OpenMetrics export or a general Redis command console.

The RESP listener accepts array requests made of bulk strings and implements a
small command subset. `SELECT` accepts database 0 only. A non-loopback RESP bind
requires a password and TLS certificate/key. Docker Compose leaves RESP off by
default and publishes only the dashboard port.

The dashboard's Data Operations tab and CLI `db call` are SSDiskDB method
interfaces, not Redis command consoles. The dashboard key explorer pages
through current storage prefixes; the lower-level `keys`, `type`, `del`, rename,
and `dbsize` methods remain partially type-aware.
