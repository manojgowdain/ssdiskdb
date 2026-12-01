# Redis Migration Guide

## Compatibility warning

SSDiskDB is not a drop-in Redis replacement. It uses LevelDB and its own
HTTP/gRPC APIs. RESP support is limited; Redis persistence files, full Redis
client behavior, and Redis Stack modules are not supported. Review the
[compatibility matrix](REDIS_PARITY_MATRIX.md) and test the exact commands your
application uses before changing endpoints.

## Pre-migration inventory

1. Record Redis version, topology, persistence/replication setup, modules, and
   client-library versions.
2. Capture actual command usage and frequency from application code or
   telemetry. Include scripts, transactions, Pub/Sub, blocking commands,
   database indexes, and error-dependent logic.
3. List key types, TTL policies, largest values/cardinalities, and required
   consistency and availability guarantees.
4. Check every command and semantic assumption against
   `REDIS_PARITY_MATRIX.md`; unsupported commands are blockers, not automatic
   fallbacks.
5. Benchmark a representative dataset and workload in an isolated environment.

## Data transfer

Redis RDB/AOF files cannot be opened by LevelDB. Use a logical export/import
process implemented and validated for the required Redis types, TTLs, binary
values, and key encoding. No general-purpose importer is currently provided.

Before writing production data, verify:

- Export completeness and stable key ordering/checkpointing.
- Serialization of binary values and nested/collection data.
- TTL conversion and behavior for already-expired records.
- Restart recovery and idempotent retry behavior.
- Counts and representative value hashes between source and destination.

## Application cutover

1. Keep Redis authoritative while testing SSDiskDB in a disposable environment.
2. Run command-level integration tests against the limited RESP subset and
   local API; do not infer support from method names.
3. Exercise concurrency, reconnects, timeouts, restarts, and large values.
4. Plan a write freeze or application-level dual-write/reconciliation strategy.
   There is no built-in replication or online synchronization.
5. Define rollback to Redis before directing production writes to SSDiskDB.
6. Monitor error rates, latency, disk usage, and data consistency during a
   staged rollout.

## Not currently suitable when

- The application depends on Redis Cluster, Sentinel, replicas, failover, or
  Redis persistence-file compatibility.
- It depends on Lua/Functions, modules, ACLs, advanced Pub/Sub, blocking
  commands, full Streams consumer groups, or complete RESP semantics.
- It requires cross-process transactions or distributed locks.
- The dataset or workload relies on large collections with predictable
  sublinear operations without prior SSDiskDB-specific benchmarks.

Treat migration as a re-platforming project with explicit acceptance and
rollback criteria, not as a connection-string change.
