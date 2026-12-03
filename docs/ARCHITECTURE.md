# SSDiskDB Architecture

## Current system

SSDiskDB is a Node.js/TypeScript embedded database. LevelDB is the persistent
store; this is not a Redis server with a Redis-compatible storage engine.

```text
Application
  ├─ Local TypeScript client
  │    └─ DatabaseCore → LevelDB
  ├─ HTTP dashboard / SSDiskDB RPC → DatabaseCore
  ├─ gRPC service → DatabaseCore
  └─ limited RESP2 listener → DatabaseCore

DatabaseCore
  ├─ key encodings, record codec
  ├─ ConfigStore: SQLite file for accounts, servers, sessions, control endpoint
  ├─ per-key in-process promise locks and LevelDB batches
  ├─ TTL index / background expiration worker
  ├─ optional bounded LRU cache and in-process metrics
  └─ local in-process Pub/Sub broker
```

### Key components

- `src/index.ts`: local database core, public API, HTTP client, connection
  factory, and local RESP server integration.
- `src/core/codec.ts`: payload and expiration record encoding.
- `src/core/keys.ts`: key/index helpers used by the existing storage layout.
- `src/core/ttl.ts`: expiration index and bounded cleanup worker.
- `src/core/cache.ts`: optional process-local LRU cache.
- `src/core/namespace.ts`: namespaced client wrapper.
- `src/core/pubsub.ts`: local process-only channel broker.
- `src/resp/server.ts`: small RESP2 array/bulk-string parser and dispatcher.
- `src/dashboard.ts`: dashboard, authentication, and SSDiskDB HTTP RPC.
- `src/grpc/`: current gRPC service and client.

## Current consistency model

Key locks are held in process memory. Some write paths use LevelDB atomic
batches, but locks do not coordinate independent processes and do not provide
multi-process transactions. Existing key prefixes and per-field collection
records are not a unified Redis key/type abstraction. Some newer structures
are serialized into a single LevelDB value, which increases read/write
amplification as the structure grows.

The RESP and Pub/Sub surfaces are adapters over the SSDiskDB API. They do not
add Redis persistence, command semantics, replication, or client isolation.
HTTP requests are independent RPC calls; they cannot preserve a Redis
transaction or subscription session.

## Target architecture for dependable Redis-like support

1. Define a typed logical-key contract: type, encoded value, expiration,
   version, and migration state.
2. Introduce a storage interface with atomic batch operations and explicit
   multi-key lock ordering. Preserve existing layouts through an audited,
   restartable migration path.
3. Implement data structures with bounded records and secondary indexes,
   rather than rewriting entire large collections.
4. Define a command registry containing arity, argument/options validation,
   key extraction, return/error type, and transport support.
5. Make transaction and WATCH state connection-scoped, validate versions while
   acquiring ordered locks, and commit all writes in one LevelDB batch.
6. Make RESP parsing incremental, bounded, and tested against protocol
   conformance cases; add session lifecycle and explicit TLS/auth controls.
7. Treat gRPC and HTTP as separate transport capability sets. Publish only
   operations with end-to-end semantics on each transport.
8. Add reference-server compatibility tests, migration tooling, observability,
   and repeatable benchmarks before claiming compatibility.

## Architectural constraints

- LevelDB is an embedded single-process database; concurrent independent
  writers to the same data directory are not supported.
- Redis replication, cluster, Sentinel, AOF, RDB, ACL, scripting, and modules
  require separate designs and are not implied by the target steps above.
- A Redis data migration must use logical exports/imports or a dedicated
  converter; Redis persistence files cannot be opened as LevelDB data.
