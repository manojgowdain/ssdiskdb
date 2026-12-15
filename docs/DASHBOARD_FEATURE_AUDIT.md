# Dashboard Feature Audit

> **Historical record (pre-0.5).** Several gaps listed here were closed in 0.5 (backups, atomic transactions, sorted-set index, cache policies, monitoring, Redis client support and migration). Current status: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md); plan: [PRODUCTION_ROADMAP.md](PRODUCTION_ROADMAP.md).

This inventory is based on `src/dashboard.ts`, the public client interface in
`src/index.ts`, `src/core/namespace.ts`, and the focused tests listed below. It
describes the repository implementation, not a promise of Redis compatibility.

## Status counts

The 20 dashboard capabilities below are grouped by user-visible feature:

| Status | Count |
|---|---:|
| Implemented | 9 |
| Partial | 8 |
| Missing | 3 |

## Capability inventory

| Capability | Status | Verified behavior and limits |
|---|---|---|
| Login and roles | Partial | Local admin, junior, and senior accounts authenticate. Sessions are stored in the folder's SQLite file for 24 hours and survive restarts; Basic Auth is also accepted. Passwords are salted scrypt hashes, and sign-in is throttled (429 after 5 failures per address and username in 15 minutes). |
| Key listing | Implemented | Lists records from String, Hash, Sorted Set, List, Set, exact-member set, geospatial, stream, and JSON storage prefixes. Internal `config:` and TTL-index entries are excluded. |
| Key pagination | Implemented | The dashboard requests at most 50, 100, or 250 records at a time. The LevelDB iterator streams records and uses an opaque cursor; it does not first materialize the full database. |
| Key search and filters | Implemented | Search is performed while iterating; type and namespace filters are supported. Bitmap records share String storage and are shown as Strings. |
| Key creation | Partial | The existing Add Key form creates Strings, Hash fields, and Sorted Set members. Other structures are available through Data Operations. |
| Key detail view | Partial | The view panel displays a selected record's value. Large individual records may still be large because some structures are stored as whole values. |
| Key deletion | Partial | Direct Delete handles String keys, Hash fields, and Sorted Set members. There is no generic whole-container delete for every advanced structure. |
| Data Operations | Implemented | A method catalog provides JSON-argument access to supported API methods. The catalog excludes lifecycle, credential, transaction, and callback methods; transport-specific unsupported methods are not presented for gRPC. |
| Role checks for operations | Implemented | Junior users can run read-only operations; writes require senior or admin. Operations marked administrative require admin. The server enforces these checks independently of the UI. |
| Destructive-action confirmation | Implemented | Deletes, pops, rename, batch, and flush require explicit confirmation in the dashboard request and a browser confirmation prompt. |
| Runtime metrics | Partial | The dashboard shows cumulative database read/write counters from `stats()`. It does not expose CPU, memory, disk capacity, per-namespace metrics, latency histograms, or a metrics-export endpoint. |
| Allowed-server management | Implemented | Admin UI supports server registration, removal, blocking/unblocking, and API-key reissue. Non-admin users see masked API keys; remote console sessions cannot administer the local server. |
| Sub-account management | Implemented | Admin-only list/create/delete, with junior/senior roles. Creation and deletion also verify the admin password. |
| Flush | Implemented | Admin-only full-database flush. A namespaced remote client flushes only its namespace, including advanced structures and their TTL-index rows. |
| Documentation tab | Partial | Static integration guidance is embedded in the dashboard; it is not generated from the API schema. |
| Remote console | Partial | A remote session proxies through the selected HTTP or gRPC client. Available operations depend on that transport; HTTP remains SSDiskDB-specific, and gRPC has a smaller method set. |
| HTTPS / mTLS | Partial | HTTPS and optional client-certificate verification can be configured through `startDashboard(port, tls)`. There is no CLI TLS configuration, automatic redirect, certificate renewal, or proxy-trust configuration. |
| Audit log and login throttling | Missing | No persistent admin audit trail, login throttling, or failed-login lockout. |
| Backup / restore and deployment management | Missing | No dashboard backup, restore, compaction, restart, or service-manager controls. |
| Cluster / replication controls | Missing | SSDiskDB has no cluster, replication, sharding, or failover control plane. |

## Relevant implementation changes

- Added bounded key listing with `getAllKeysPage({ cursor, limit, search, type, namespace })`.
- Added the Data Operations tab and a server-side method allowlist. Credential and
  lifecycle methods are not callable through `/api/rpc`.
- Applied the shared namespace wrapper to HTTP RPC calls and extended namespace
  listing and flush to advanced data prefixes.
- Added gRPC support for paginated key listing, while keeping the gRPC operation
  catalog limited to methods actually implemented by that transport.
- Required the admin role for sub-account creation/deletion and validate the
  requested sub-account role.

## Evidence

Focused coverage is in `tests/auth.test.js`, `tests/namespace.test.js`,
`tests/scan.test.js`, `tests/grpc.test.js`, and `tests/cli.test.js`. These tests
exercise HTTP authentication and role checks, paginated listing, namespace
isolation/flush, gRPC pagination, and CLI data operations. They do not replace a
browser-driven visual or accessibility test.

## Remaining work

The largest dashboard gaps are secure password hashing and session lifecycle,
rate limiting and audit events, full typed-key semantics, whole-container
deletion for advanced structures, dedicated structure-specific editors, and
live operational metrics beyond database counters. These require explicit
design and tests; no placeholder controls are shown for them.
