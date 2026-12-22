# Dashboard Guide

Internal summary of the browser dashboard ("SSDiskDB Insights"). The public,
illustrated guide is `docs/content/developer-tools/dashboard.md` (`/dashboard/`).
Source: `legacy/node-0.x/dashboard/server.ts` (HTTP API) and `legacy/node-0.x/dashboard/ui/src` (React UI).

The dashboard is served by the SSDiskDB server; the browser never opens
LevelDB. Start it with `ssdiskdb start`, `ssdiskdb service install`, or:

```ts
const db = await connect({
  storagePath: "./data/ssdiskdb",
  startDashboard: true,
  dashboardPort: 8971
});
```

## Sign-in and first run

A new database has no admin account. The setup page asks for the one-time
token printed by `ssdiskdb start` / `ssdiskdb service install` (as
`/setup?token=...`), or the account is created with
`ssdiskdb credentials --username NAME --password PASSWORD` (before or while the
server runs). `SSDISKDB_USERNAME`/`SSDISKDB_PASSWORD` create it on first start.

The sign-in page has two modes: **Account** (admin or sub-account) and
**Connection URI** (`ssdiskdb://<api-key>@host:8971/<server-id>`), which browses
one allowed server's namespace remotely; remote sessions do not see Storage,
Backups, Allowed servers, Accounts or Pub/Sub. Sessions are stored in the
folder's SQLite file, survive restarts, and last 24 hours or until sign-out.
Failed sign-ins are throttled.

## Pages

Navigation uses hash routes (`#/overview`, `#/keys?search=user`, ...).

| Group | Page | Notes |
| --- | --- | --- |
| Data | Overview | Widgets: Summary, Throughput (reads/writes/deletes per second; "Show table"), Storage used, Keys by type, Expiring soon, Keys by namespace, Cache, Activity since start, Connect an app. Live refresh (default 2 s, Pause/Resume); key counts every 30 s, capped at 50,000 records. "Edit layout": drag or arrow buttons to move, Half/Full width, Hide/Show, Reset layout. Layout is stored per user in browser localStorage. |
| Data | Keys | Search (case-insensitive substring), type filter, namespace filter, pages of 25/50/100/200. Rows per hash field / sorted-set member. View (copy key, copy value, edit value for string/JSON/hash field), copy key, delete. Add key: string, hash field, list, set, sorted-set member, JSON document, each with an expiry. Expires column with countdown; expiry dialog: Never, 5 min, 1 h, 1 day, 7 days, 30 days, custom length, exact date. For hash/zset rows the dialog expires the whole key (`expire`), while Add key/Edit on a hash field sets that field's own TTL (`hset` with `ttl`). Bulk: Set expiry, Delete selected. Flush (admin, type "flush"). |
| Data | Operations | Whole operation catalog (`GET /api/operations`), JSON argument array, confirmation for destructive operations, admin-only `flush`/`flushall`, read-only for juniors. |
| Data | Pub/Sub | Pattern watcher over SSE, channels with subscribers, Publish form (admin/senior). In-process only. |
| Server | Storage | `GET /api/storage`: disk space, files on disk by kind, size by type and namespace, largest keys, time to expiry, health checks, cache, engine. Maintenance (admin, `POST /api/maintenance`): compact, check (+ repair indexes), read-only on/off, empty cache. |
| Server | Backups | Admin only, `GET/POST /api/backups`, `GET/POST /api/backups/file`. Back up now (optional passphrase, optional upload), list here/bucket, download, add from a file (checksum-verified), copy to/from bucket, delete per place, restore (replace with typed confirmation, or merge; safety copy `before-restore-*`), schedule (interval, keep, upload), bucket connection (AWS S3, R2, B2, Spaces, Wasabi, other) tested by write/list/delete. |
| Server | Allowed servers | Add (ID or IP, optional key >= 8 chars), status (Online if heartbeat < 30 s, Offline, Blocked), Show/Hide key and Copy URI (admin), Block/Unblock, New key (admin), Remove. |
| Server | Accounts | Admin only. Create/remove senior and junior accounts; both need the admin password. |
| You | Connect | Snippets for Node.js (URI, gRPC, embedded), Python, Go, HTTP (curl), Redis libraries (server ID + API key as username/password), CLI. |
| You | Settings | Theme (system/light/dark), accent (green/blue/plum/clay), density (comfortable/compact), Overview refresh (2/5/10/30 s), chart window (1/2/5/15 min), rows per page (25/50/100/200), Reset everything. Stored per user in localStorage. |

## Roles

Enforced by the server:

- **Admin**: everything, including full API keys, reissuing keys, Copy URI,
  flush, admin-only operations, storage maintenance and the storage path,
  Backups and Accounts.
- **Senior**: data writes (keys, expiry, write operations), Publish, and adding,
  blocking and removing allowed servers (keys masked). No Backups, Accounts,
  maintenance, flush or key reissue.
- **Junior**: read-only. Can view Overview, Keys, Storage figures, Pub/Sub
  messages and the allowed-server list (keys masked), and run read operations.
  Cannot change data or expiry (`POST /api/keys/ttl` returns 403).

## Runtime figures

Overview figures are process-wide counters from `stats()`, sampled in the
browser while the page is open. Key counts and sizes are per namespace. Long-term
metrics: Prometheus `GET /metrics` (admin session or
`Authorization: Bearer $SSDISKDB_METRICS_TOKEN`).

## Network and security

The CLI dashboard binds to all interfaces by default (`--host` changes it;
`service install` defaults to `127.0.0.1`). Use `--tls-key FILE --tls-cert FILE`
or `dashboardTls` for HTTPS; there is no automatic HTTP redirect. Passwords are
salted scrypt hashes; there is no audit log. `/health` checks storage and
answers 503 when it fails. Do not expose the dashboard to the internet without
TLS and a protected network.
