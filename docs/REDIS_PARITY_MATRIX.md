# Redis Compatibility Matrix

## Scope and status labels

This matrix compares the current SSDiskDB implementation with Redis OSS 7.x
command and protocol behavior. It does not claim Redis Stack, modules, ACL, or
enterprise features. Status is based on the code and tests in this repository,
not inferred from API names.

- **Partial**: some operations exist, with important command or semantic gaps.
- **Experimental**: implemented for limited local use; not safe to treat as Redis.
- **Unsupported**: no compatible implementation.
- **Transport gap**: local methods exist but this transport cannot provide them.

## Protocol and clients

| Area | Status | Current behavior and gap |
|---|---|---|
| RESP2 | Partial | `src/resp/server.ts` parses arrays of bulk strings and implements a small command subset; it does not implement the complete RESP2 grammar or command surface. |
| RESP3 | Unsupported | No RESP3 negotiation or RESP3 data types. |
| Redis clients / `redis-cli` | Partial | Basic commands may work; clients relying on handshake, INFO, command metadata, full error codes, or unsupported commands will not. |
| Database selection | Partial | Only `SELECT 0` is accepted; no isolated Redis logical databases. |
| HTTP RPC | Partial | SSDiskDB-specific API, not RESP or Redis command semantics. |
| gRPC | Transport gap | The protobuf contract lacks most APIs added to the local client. |
| TLS/auth on RESP | Partial | Non-loopback listeners require password and TLS certificate/key; there is no Redis ACL or username policy. |

## Command families

| Redis family | Status | Coverage / known gaps |
|---|---|---|
| Strings | Partial | Basic set/get, numeric, append, and length methods exist; Redis options such as NX/XX/GET/KEEPTTL and exact error/return semantics are incomplete. |
| Key commands | Partial | Key enumeration, type checks, rename, delete and expiration cover every data type. Unlike Redis, one name may hold several types at once, and command options are limited. |
| Hashes | Partial | Field methods exist and key-level expiry applies to every field; full command options and optimized hash scans are absent. |
| Lists | Partial | Basic push/pop/range/index methods exist; blocking operations, inserts, trims, and full edge semantics are absent. Values are stored as a whole collection. |
| Sets | Partial | Basic add/remove/member/cardinality methods exist; set algebra, scans, and full key typing are absent. Values are stored as a whole collection. |
| Sorted sets | Partial | Basic score/range/rank/cardinality methods exist; score bounds, lex ranges, weighted operations, and efficient ordered indexes are absent. |
| Transactions / WATCH | Experimental | Current queue is local to a database instance, covers only selected write calls, and does not guarantee Redis atomicity or per-client isolation. |
| Pub/Sub | Experimental | In-process only. No remote subscription transport, persistence, or cross-process delivery. |
| Bitmaps | Partial | BIT operations are limited; BITFIELD is not Redis's width/signedness/overflow/offset model. |
| HyperLogLog | Experimental | `pf*` methods keep exact serialized members, not a bounded probabilistic Redis HyperLogLog representation. |
| Geospatial | Partial | Basic coordinate/distance/search helpers; no full Redis GEO command family or indexing guarantees. |
| Streams | Partial | Basic append/range/read only; no consumer groups, ACK, blocking reads, trimming, or complete ID validation. |
| JSON | Partial | Basic document and simple path operations; not RedisJSON path syntax, multi-match behavior, or module compatibility. |
| Scripting / functions | Unsupported | No Lua EVAL, Redis Functions, or script cache. |
| Pub/Sub sharding / cluster | Unsupported | No cluster routing or sharded Pub/Sub. |
| Modules / Redis Stack | Unsupported | No modules, Search, TimeSeries, Bloom, or Redis Stack compatibility. |

## Storage and operations

| Capability | Status | Current behavior and gap |
|---|---|---|
| Persistence | Partial | LevelDB persistence; not Redis RDB/AOF and not compatible with Redis data files. |
| Atomic batches | Partial | Some SSDiskDB string batch operations use a LevelDB batch; this is not a general Redis transaction implementation. |
| Expiration | Partial | SSDiskDB millisecond TTL metadata; semantics are not uniform across collection APIs. |
| Replication / HA | Unsupported | No replica protocol, failover, Sentinel, or quorum. |
| Cluster / sharding | Unsupported | Embedded single-store architecture; no distributed key routing. |
| Backup / restore | Unsupported | No supported online Redis-style snapshot, export/import, or restore workflow. |

## Readiness criteria for stronger claims

Before calling a subsystem Redis-compatible, add command-level tests against a
Redis 7.x reference server covering normal behavior, errors, option parsing,
missing/wrong-type keys, TTL, and concurrent access. Add client-library
integration tests for each advertised client and transport. Keep differences
and unsupported commands explicit in release documentation.
