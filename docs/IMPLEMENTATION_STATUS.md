# Implementation Status

## Summary

SSDiskDB is a persistent LevelDB-backed database with Redis-inspired local
methods, an HTTP dashboard/RPC service, a limited gRPC contract, and an
optional RESP2 listener. It is not a Redis replacement. Method names alone do
not imply Redis command semantics.

## Verified implementation and limitations

| Subsystem | Status | Evidence / limitation |
|---|---|---|
| String API and persistence | Implemented for SSDiskDB | LevelDB records persist across reopen; semantics and record format are SSDiskDB-specific. |
| Paginated key explorer | Implemented | `getAllKeysPage` scans all recognized storage prefixes with a bounded page size. Dashboard UI uses pages, search, type, and namespace filters. |
| Public key-family semantics | Partial | `keys`, `type`, rename, delete, expiration, and database-size helpers are not a fully unified typed-key model. |
| Hashes and Sorted Sets | Partial | Field/member APIs are implemented; type metadata and complete Redis key behavior are absent. |
| Lists and Sets | Partial | Basic operations exist locally and over HTTP; whole-collection serialization and missing command families limit scale and parity. |
| Bit operations / BITFIELD | Partial | Basic bit helpers exist; BITFIELD operates on individual bits, not Redis integer widths and signed/unsigned rules. |
| `pf*` exact-member sets | Not Redis-compatible | Stores exact serialized members, not a bounded probabilistic HyperLogLog. |
| Geospatial / Streams / JSON | Partial | Basic methods exist locally and over HTTP; indexing, Stream consumer groups, and full JSON path semantics are absent. |
| CLI data access | Implemented | `db methods` and `db call` cover the data-operation catalog locally and over HTTP/gRPC; gRPC remains limited. |
| Dashboard data operations | Implemented | Role-gated JSON-argument workbench; Add Key/Direct Delete remain limited to String, Hash, and Sorted Set cases. |
| Dashboard metrics | Partial | Displays process-wide read/write counters only; no resource, latency, or Prometheus metrics. |
| HTTP RPC | SSDiskDB-specific | Action/argument endpoint uses a method allowlist and shared namespace wrapper; not generic REST or Redis protocol. |
| gRPC | Transport gap | Protobuf currently includes String, bulk/batch, basic Hash/Sorted Set, scan, paginated keys, stats, and flush. Other methods explicitly reject. |
| Transactions / WATCH | Experimental | Limited, instance-scoped, sequential, and not atomic as a Redis transaction. |
| Pub/Sub | Local-only | In-process broker. Remote HTTP subscriptions and gRPC subscriptions are unsupported. |
| RESP listener | Partial | RESP2 array/bulk-string subset only. No RESP3, complete commands, Redis ACL, or subscription commands. Non-loopback listeners require password and TLS. |
| Authentication / sessions | Partial | No built-in account: the admin is created first via the CLI or a one-time setup link. Roles, session checks and SQLite-backed sessions are implemented. Password hashes are unsalted SHA-256, and there is no login throttling, CSRF origin check, or audit log. |
| Client-side encryption | Removed | `encryptionKey` and `+encry` URIs throw. Values written encrypted by 0.3.x raise `LegacyEncryptedValueError`. Use disk encryption and TLS. |
| Backup, replication, cluster, modules | Unsupported | No supported backup/restore, replication, cluster, sharding, HA, Redis Stack, or module implementation. |
| Benchmarks | Historical only | Existing benchmarks do not measure newly added structures, the dashboard workbench, or a full Redis workload. |

## Completed in the CLI/dashboard integration pass

- Added bounded all-type key paging and applied it to the dashboard's explorer.
- Added search and type/namespace filters, and made storage types visible for
  advanced structures.
- Added the Data Operations tab with an explicit method catalog, JSON argument
  editor, write-role enforcement, admin-only operation checks, and destructive
  confirmation.
- Added CLI `db methods` and `db call`, including local, HTTP, and gRPC
  connection options; destructive methods require `--yes`.
- Replaced manual HTTP RPC key-prefix mutation with the shared namespace
  wrapper, extended namespace listing/flush to advanced types, and restricted
  RPC dispatch to the data-operation catalog. Credential/lifecycle methods are
  not callable over RPC.
- Added paginated key listing to the gRPC contract and client.
- Required admin role for dashboard sub-account creation/deletion.
- Added integration coverage for paging, namespace isolation and flush,
  operation permissions, RPC allowlisting, CLI calls, and gRPC paging.

## Remaining high-priority work

1. Define and implement a unified typed-key model before claiming Redis-like
   `DEL`, `TYPE`, `KEYS`, `DBSIZE`, rename, and expiry semantics across all
   structures.
2. Replace or disable non-atomic transaction semantics.
3. Replace whole-collection serialization where bounded scaling is required.
4. Harden credential hashing and session lifecycle; add login throttling and
   auditable administrative events.
5. Add reference Redis differential tests for any advertised compatible
   command subset.
6. Add browser-driven visual/accessibility tests and a live Redis-client
   compatibility matrix.
7. Define an operational design before implementing backup/restore,
   replication, high availability, or cluster management.

## Evidence and how to verify

The focused validation commands are:

```powershell
npm run build
npm run typecheck
node --test tests/scan.test.js tests/namespace.test.js tests/grpc.test.js tests/auth.test.js tests/cli.test.js
```

`npm test` runs the full repository suite. These tests validate SSDiskDB
behavior and transport integration; they do not prove Redis compatibility. The
dashboard has no browser-driven visual/accessibility test yet.
