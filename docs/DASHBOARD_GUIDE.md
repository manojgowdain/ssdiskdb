# Dashboard Guide

The browser dashboard is served by SSDiskDB; it does not access LevelDB
directly. A local dashboard can be started with:

```ts
const db = await connect({
  storagePath: "./data/ssdiskdb",
  startDashboard: true,
  dashboardPort: 8971
});
```

The CLI starts the local dashboard with `ssdiskdb start`. A new database has no
admin account and no built-in login: create one with
`ssdiskdb credentials --username NAME --password PASSWORD` (works before or
while the server runs) or open the one-time setup link that `ssdiskdb start`
prints. Until then the dashboard shows only the setup page. Dashboard sessions
are stored in the database folder's SQLite file, survive restarts, and last 24
hours or until logout.

## Cache Keys

The key explorer reads pages of 50, 100, or 250 records, and offers next/previous
navigation, substring search, storage-type filtering, and namespace filtering.
It recognizes String, Hash, Sorted Set, List, Set, exact-member set,
geospatial, stream, and JSON storage records. Bitmap records share the String
storage prefix and are consequently labelled Strings.

The explorer does not load every database record into browser memory. A legacy
`GET /api/keys` request without page parameters still returns the former
unpaged array for compatibility; the dashboard itself always sends a page
limit.

The existing Add Key form supports Strings, Hash fields, and Sorted Set
members. Direct Delete supports String keys, Hash fields, and Sorted Set
members. For Lists, Sets, bit operations, exact-member sets, geospatial data,
Streams, and JSON, use Data Operations. Some collection values are serialized
as a whole, so one individual row may itself be large.

## Data Operations

Select an operation and edit its JSON argument array. The examples are derived
from the API method catalog; argument order follows the TypeScript method
signature. For example:

```json
["profile", "role", "admin"]
```

is the argument array for `hset(name, key, value)`.

The server enforces junior read-only access, admin-only operations, and
explicit confirmation for operations that can delete, pop, rename, batch, or
flush data. The operation list follows the active transport; the gRPC
connection exposes only operations in the current protobuf contract. Data
Operations does not expose credentials, lifecycle methods, transaction
callbacks, or Pub/Sub subscriptions.

## Runtime counters

The overview shows the current page size, database mode, and cumulative reads
and writes returned by `stats()`. These are process-wide counters. There is no
per-namespace breakdown, CPU/memory/disk graph, latency histogram, or
Prometheus endpoint.

## Allowed Servers and Sub-accounts

The local dashboard can register/remove remote identities, block/unblock
registrations, and reissue API keys. Only admins see full API keys. The
Sub-accounts tab is admin-only and supports junior and senior roles:

- Junior: read-only access to data operations.
- Senior: data writes, but not admin-only operations.
- Admin: full dashboard administration.

Account creation and deletion require the admin password in addition to an
admin session. A remote console cannot administer the local server's account
or allowed-server configuration.

## Flush

Flush Cache clears the active database and is restricted to admins. A remote
HTTP namespace flush clears only that registered client's namespaced records.
Use this action carefully; it is not an undoable operation.

## Network and security

The CLI dashboard is reachable on all interfaces by default. Keep it on a
trusted network, start it with `ssdiskdb start --tls-key FILE --tls-cert FILE`,
or configure `dashboardTls` through the programmatic API. There is no automatic
HTTP redirect. Passwords are salted scrypt hashes and repeated failed sign-ins
are throttled, but there is no audit log. Do not treat the dashboard as a hardened
internet-facing administration service.

The dashboard's `/health` endpoint reports that the HTTP handler is alive. It
does not check storage readiness, remote dependencies, or full application
health.
