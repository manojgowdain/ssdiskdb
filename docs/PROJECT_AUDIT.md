# SSDiskDB Project Audit

> **Historical record (pre-0.5).** Several gaps listed here were closed in 0.5 (backups, atomic transactions, sorted-set index, cache policies, monitoring, Redis client support and migration). Current status: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md); plan: [PRODUCTION_ROADMAP.md](PRODUCTION_ROADMAP.md).

## Executive summary

SSDiskDB is a Node.js/TypeScript embedded key-value database backed by LevelDB.
It has existing String APIs, TTL/index support, optional caching and
application encryption, plus dashboard/HTTP RPC and gRPC transports. Recent
work adds Redis-inspired local methods, a small RESP2 listener, and
experimental advanced data structures.

The project is **not Redis-compatible as a whole**. RESP is a small subset;
collections and advanced types have semantic, scaling, and transport gaps.
Redis transactions, complete Pub/Sub, RESP3, replication, Redis Cluster,
scripts, modules, and Redis Stack compatibility are not present. API names
must not be treated as evidence of command conformance.

## Architecture

- `src/index.ts` owns the core database implementation, client APIs, transport
  setup, and connection factory.
- `src/core/codec.ts`, `keys.ts`, `ttl.ts`, `cache.ts`, and `metrics.ts` provide
  record encoding, key formats, expiration, caching, and counters.
- `src/core/namespace.ts` provides namespace wrappers.
- `src/core/pubsub.ts` implements process-local Pub/Sub.
- `src/resp/server.ts` implements a limited RESP2 array/bulk-string protocol.
- `src/dashboard.ts` implements the dashboard and SSDiskDB-specific HTTP RPC.
- `src/grpc/` and `proto/ssdiskdb.proto` define the gRPC contract.
- `src/cli.ts`, Docker files, and package scripts provide deployment tooling.

LevelDB is embedded and process-local key locks do not coordinate multiple
processes. Several collections are stored as whole serialized values. The
current layout is not a Redis-compatible typed-key abstraction.

## Current implementation findings

| Area | Finding |
|---|---|
| Core data | Existing String/TTL persistence is distinct from Redis RDB/AOF. |
| Key commands | Enumeration and management paths do not consistently cover every namespace/type. |
| Collections | Basic Hash/List/Set/Sorted Set APIs exist; command coverage and semantics are partial. Whole-value collections can scale poorly. |
| Transactions | Local MULTI queues selected operations and executes them sequentially; this is not an atomic Redis transaction. WATCH is not a complete concurrency protocol. |
| Pub/Sub | Broker is local to one process; remote HTTP subscriptions cannot deliver events and now fail explicitly. |
| Advanced APIs | BITFIELD semantics are incomplete; `pf*` stores exact members rather than probabilistic HLL; Streams and JSON omit major Redis semantics. |
| RESP | Limited RESP2 command subset; no RESP3, full argument validation, full database isolation, or ACL. External binds now require password and TLS. |
| gRPC | Most recently added methods are not in the gRPC contract. |
| Benchmarking | Historical results show core SET/GET throughput regressions; no new API/RESP benchmark has been run. |
| Security | RESP default exposure was corrected; dashboard/gRPC controls and credential/session hardening still need separate review. |

## Security and reliability priorities

1. Keep RESP loopback-only unless remote access is necessary; remote listeners
   now require TLS and a password, and Docker Compose no longer publishes RESP.
2. Audit dashboard and gRPC listener defaults, TLS, authentication, sessions,
   rate limits, and secret handling.
3. Replace/disable non-atomic transaction semantics before promoting them.
4. Define safe single-process ownership for each LevelDB directory.
5. Add reference Redis differential tests and migration/recovery procedures.
6. Measure collection growth and rewrite costs before claiming scale.

See [SECURITY_AUDIT.md](SECURITY_AUDIT.md) and
[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) for status and limitations.

## Roadmap

1. Stabilize key/TTL/type semantics and correct storage consistency.
2. Establish typed storage and restartable migration from existing prefixes.
3. Implement and differential-test core Redis data types.
4. Make transactions per-connection and atomically committed; complete RESP
   interoperability incrementally.
5. Add advanced structures only with bounded/indexed storage and conformance
   suites.
6. Harden all network services, then plan backup, operations, and only
   separately approved distributed features.

See [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) and
[REDIS_PARITY_MATRIX.md](REDIS_PARITY_MATRIX.md).
