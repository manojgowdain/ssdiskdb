# SSDiskDB Documentation Audit

> **Historical record (pre-0.5).** Several gaps listed here were closed in 0.5 (backups, atomic transactions, sorted-set index, cache policies, monitoring, Redis client support and migration). Current status: [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md); plan: [PRODUCTION_ROADMAP.md](PRODUCTION_ROADMAP.md).

## Scope

This audit records the implementation-backed claims on the single-file
documentation site (`index.html`) and the supporting feature matrix in
[`DOCUMENTATION_FEATURE_MATRIX.md`](DOCUMENTATION_FEATURE_MATRIX.md). It is a
source review, not a Redis compatibility certification or an independent
security assessment.

The audit checked the public TypeScript client and connection factory,
HTTP/dashboard routes, CLI and environment-variable handling, gRPC protobuf
service and server, RESP command dispatcher, LevelDB storage, Docker files,
package metadata, and the focused tests that exercise the documented examples.

## Accuracy decisions

| Topic | Documented behavior |
|---|---|
| Storage | The Node.js client uses LevelDB via the `level` package. It is not SQLite, and Redis RDB/AOF files cannot be opened as SSDiskDB data. A database directory is owned by one process. |
| Public API | The local JavaScript/TypeScript client is the broadest interface. The API reference lists method families, return-value differences, and limitations; Redis-like names do not imply Redis command semantics. |
| Transports | HTTP RPC is an SSDiskDB-specific action/argument endpoint. gRPC is limited to methods in `proto/ssdiskdb.proto`. RESP is a partial RESP2 listener. The site distinguishes local, HTTP, gRPC, and RESP coverage. |
| Remote operations | HTTP transaction and Pub/Sub calls reject explicitly. Allowlisted data RPC methods now use the shared namespace wrapper; API-key registration remains the authorization boundary, and process-wide statistics are not isolated by namespace. |
| Transactions and Pub/Sub | Local transaction calls queue selected operations sequentially and are not an atomic Redis transaction. Pub/Sub is in-process; remote HTTP and gRPC subscriptions are not supported. RESP implements PUBLISH, not SUBSCRIBE. |
| Advanced structures | `pf*` stores exact serialized members rather than probabilistic HLL data. Bitfield operations target individual bits. Geospatial, streams, and JSON helpers have limited semantics and are not Redis module compatibility. |
| TLS and credentials | Dashboard TLS is configured programmatically; CLI dashboard startup is HTTP by default. CLI gRPC startup binds to `0.0.0.0:8972` without TLS by default. Non-loopback RESP requires a password and TLS. Dashboard passwords currently use unsalted SHA-256, with no rate limiting or audit log. |
| Configuration | The site lists environment variables read by the CLI and describes Docker behavior based on the entrypoint and Compose file. Dashboard TLS does not have a dedicated environment-variable interface. |
| Unsupported capabilities | Replication, clustering, sharding, HA, backup/restore workflows, Redis persistence-file import, RESP3, Redis ACL, Lua, Redis modules/Stack, queues/jobs, time-series, vector search, and non-Node official SDKs are identified as unsupported. |

## Example coverage

The site includes examples for:

- Installing and opening a local database, writing/reading/deleting a value, and
  closing the client.
- TTL, key operations, bulk operations, scans, hashes, lists, sets, and sorted
  sets.
- Bitmap, exact-member, geospatial, stream, and JSON helpers.
- Authenticated HTTP RPC, dashboard login, gRPC client TLS, programmatic
  dashboard TLS, CLI RESP startup, and Docker Compose.

The local API examples are checked against the public client implementation and
focused automated tests. The HTTP/RPC, CLI, TLS, and Docker examples are
implementation-reviewed; their values are placeholders and must be replaced
with deployment-specific endpoints, credentials, and certificate files.

## Security and operations notes retained

- Dashboard and gRPC listeners must not be exposed publicly with their default
  HTTP/insecure configurations.
- Dashboard cookie sessions are stored in the database folder's SQLite file and
  expire after 24 hours. The current
  cookie is HttpOnly and SameSite Strict but is not marked Secure by the
  implementation.
- Dashboard passwords use unsalted SHA-256; there is no login rate limit,
  lockout, or audit log.
- Dashboard session cookies are not marked Secure by the current implementation.
- Application-level value encryption does not replace transport TLS. Its key
  must be protected separately; there is no automatic key-rotation tool.
- The default Docker Compose configuration publishes the dashboard only and
  does not start or publish RESP.
- Backups and recovery remain operator responsibilities; the project does not
  ship a supported online backup/restore workflow.

## Validation record

The source audit is paired with `tests/docs-site.test.js`, which checks
documentation anchors, metadata, critical compatibility/security language, the
requested logo, and the existence of this audit and feature matrix.
`tests/docs-examples.test.js` executes representative local API and advanced
structure examples against an isolated LevelDB directory. Run the focused
checks with:

```sh
node --test tests/docs-site.test.js tests/docs-examples.test.js
```

The dashboard and CLI integration inventory is in
[`DASHBOARD_FEATURE_AUDIT.md`](DASHBOARD_FEATURE_AUDIT.md),
[`CLI_REFERENCE.md`](CLI_REFERENCE.md), and
[`CLI_DASHBOARD_PARITY.md`](CLI_DASHBOARD_PARITY.md). API and operational
testing details are in [`API_REFERENCE.md`](API_REFERENCE.md),
[`DASHBOARD_GUIDE.md`](DASHBOARD_GUIDE.md), and
[`END_TO_END_TESTING.md`](END_TO_END_TESTING.md).

This audit does not claim that a browser-based visual test or a Redis
differential suite was run.
