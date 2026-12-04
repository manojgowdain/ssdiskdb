# Implementation Status

## Summary

SSDiskDB is a persistent LevelDB-backed database with Redis-inspired local
methods, an HTTP dashboard/RPC service, a gRPC service, and an optional RESP2
listener. It is not a Redis replacement. Method names alone do
not imply Redis command semantics.

## Verified implementation and limitations

| Subsystem | Status | Evidence / limitation |
|---|---|---|
| String API and persistence | Implemented for SSDiskDB | LevelDB records persist across reopen; semantics and record format are SSDiskDB-specific. |
| Paginated key explorer | Implemented | `getAllKeysPage` scans all recognized storage prefixes with a bounded page size. Dashboard UI uses pages, search, type, and namespace filters. |
| Public key-family semantics | Implemented | `del`, `unlink`, `exists`, `type`, `rename`, `keys`, `randomkey`, `dbsize` and expiry (`expire`/`ttl`/`persist`) cover every data type (0.4). Unlike Redis, one name may hold several types at once; `del(key, { type })` deletes one of them. |
| Hashes and Sorted Sets | Partial | Field/member APIs are implemented with an unambiguous key encoding (names may contain `:`; 0.3 keys are migrated once). No key-wide expiry or complete Redis key behavior. |
| Lists and Sets | Partial | Basic operations exist locally, over HTTP and over gRPC; whole-collection serialization and missing command families limit scale and parity. |
| Bit operations / BITFIELD | Partial | Basic bit helpers exist; BITFIELD operates on individual bits, not Redis integer widths and signed/unsigned rules. |
| `pf*` exact-member sets | Not Redis-compatible | Stores exact serialized members, not a bounded probabilistic HyperLogLog. |
| Geospatial / Streams / JSON | Partial | Basic methods exist locally, over HTTP and over gRPC, with validated coordinates, monotonic stream IDs and safe JSON paths. Indexing, Stream consumer groups, and full JSON path semantics are absent. |
| CLI data access | Implemented | `db methods`, `db call`, `ttl`, `expire` and `persist` work locally (forwarded to a running server) and over HTTP/gRPC. |
| Dashboard data operations | Implemented | Role-gated JSON-argument workbench. Delete works for every key type; Add Key covers String, Hash and Sorted Set entries. |
| Dashboard metrics | Partial | Displays process-wide read/write counters only; no resource, latency, or Prometheus metrics. |
| HTTP RPC | SSDiskDB-specific | Action/argument endpoint uses a method allowlist and shared namespace wrapper; not generic REST or Redis protocol. |
| gRPC | Implemented | Typed RPCs plus a generic `Call` RPC cover the whole data catalog. Transactions and Pub/Sub explicitly reject. TLS from code, or `--tls-key`/`--tls-cert` on the CLI. |
| Transactions / WATCH | Experimental | Every write is queued between `multi()` and `exec()` (0.4), but execution is instance-scoped, sequential, and not atomic as a Redis transaction. Transports are never captured. |
| Pub/Sub | Local-only | In-process broker. Remote HTTP subscriptions and gRPC subscriptions are unsupported. |
| RESP listener | Partial | RESP2 subset with `SET` options, `MSET`, multi-pair `ZADD` and inline commands. No RESP3, complete commands, Redis ACL, or subscription commands (they answer an error). Non-loopback listeners require password and TLS. |
| Authentication / sessions | Partial | No built-in account: the admin is created first via the CLI or a one-time setup link. Roles, session checks and SQLite-backed sessions are implemented. Passwords are salted scrypt hashes (older SHA-256 hashes are upgraded at the next sign-in), sign-in is throttled (5 failures per address and username per 15 minutes), and cookie-authenticated writes from another site are refused. There is no audit log. |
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

## Completed in the 0.4 findings pass

- Remote callers are always namespaced (by server ID or IP); namespaces are
  percent-encoded so IDs cannot collide.
- JSON paths refuse prototype segments; the dashboard is a React app that
  renders untrusted text safely; cross-site writes are refused.
- Passwords use salted scrypt with sign-in throttling.
- Hash/sorted-set keys use an unambiguous encoding, with a one-time migration.
- Typed-key `del`/`type`/`keys`/`dbsize`; counters, scores, coordinates and
  bit offsets are validated; stream IDs are monotonic; `pfmerge` keeps the
  destination; Pub/Sub unsubscribe removes every listener.
- MULTI queues every write; RESP `SET` options, `MSET`, `ZADD` pairs and inline
  commands; CLI TTL commands work remotely; malformed JSON is a 400.
- The whole catalog runs over gRPC; the CLI can serve HTTPS and gRPC TLS.
- `exists`, `rename` and expiry (`expire`/`ttl`/`persist`) cover every data type;
  `del(key, { type })` deletes one type of a name, and the dashboard's row
  Delete uses it.

## Remaining high-priority work

1. Replace or disable non-atomic transaction semantics.
2. Replace whole-collection serialization where bounded scaling is required.
3. Add auditable administrative events (an audit log).
4. Add reference Redis differential tests for any advertised compatible
   command subset.
5. Add browser-driven visual/accessibility tests and a live Redis-client
   compatibility matrix.
6. Define an operational design before implementing backup/restore,
   replication, high availability, or cluster management.

## Evidence and how to verify

The focused validation commands are:

```powershell
cd sdk
npm run build
npm run typecheck
npm test
```

`npm test` runs the full SDK suite. These tests validate SSDiskDB
behavior and transport integration; they do not prove Redis compatibility. The
dashboard has no browser-driven visual/accessibility test yet.
