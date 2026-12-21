# Phase 7: Go dashboard backend (17 steps)

> **Performance (plan G.9).** In 7.7–7.8 collect timestamped engine samples for the overview. Test interval rates, histogram deltas, idle intervals, counter resets and unavailable system counters.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **7.1 HTTP skeleton.** Config (port 8970, data dir, engine admin
  address and token), `net/http` server, `/healthz`, graceful shutdown.
  **Check:** `go test ./...` and `curl /healthz`.
- [x] **7.2 Store.** `modernc.org/sqlite`, `dashboard.sqlite`, WAL,
  `schema_migrations`, tables `admin_account`, `subaccounts`, `sessions`,
  `settings`, `audit_log`.
  **Check:** migration up, down and up again in a test.
- [x] **7.3 First-run import.** If `dashboard.sqlite` is missing: back up the
  engine's file to `.pre-1.0.bak`, copy admin, sub-accounts and the
  `connection` setting. Never write the source.
  **Check:** a test on the corpus shows the source file is byte-identical
  afterwards and the accounts arrive.
- [x] **7.4 Passwords.** scrypt `scrypt$N$r$p$salt$hash` and legacy SHA-256
  verification, rehash on sign-in, username and password rules
  (`config-store.ts`).
  **Check:** every corpus account signs in.
- [x] **7.5 Sign-in.** Setup token (printed once), `/api/setup`,
  `/api/session`, `/api/login`, `/api/logout`, cookie `session`
  (`HttpOnly; SameSite=Strict; Secure` on TLS, 24 h), throttle of 5 per 15
  minutes.
  **Check:** tests for each, including the throttle.
- [x] **7.5a Remote sign-in.** `/api/login` with `type: "remote"` and a
  `connectionUri` (ssdiskdb://, ssdiskdb+https://; ssdiskdb+grpc:// once the
  Go client has gRPC): verify by handshake, keep the session in memory only,
  route Keys, Overview and Operations through the go-sdk client, and answer 501
  on Storage and Maintenance as 0.5 does.
  **Check:** a dashboard signed in to a second engine sees only that
  namespace.
- [x] **7.6 Roles and audit.** Middleware for admin, senior and junior (the
  rules from section D); every change writes an `audit_log` row.
  **Check:** a role-matrix test over all routes.
- [x] **7.7 Engine client.** gRPC admin client generated from
  `admin.proto`, with a fake server for tests.
  **Check:** client tests pass against the fake and against a real
  `ssdiskdb-server`.
- [x] **7.8 Routes: overview.** `/api/overview`, `/api/stats`,
  `/api/operations` (GET and POST).
  **Check:** the UI Overview and Operations tests pass against Go.
- [x] **7.9 Routes: keys.** `/api/keys` (GET, POST, DELETE),
  `/api/keys/ttl`, `/api/flush`.
  **Check:** the UI Keys tests pass.
- [x] **7.10 Routes: servers and accounts.** `/api/servers*` (through the
  engine) and `/api/subaccounts`.
  **Check:** role tests; an API key is shown only to admin.
- [x] **7.11 Routes: storage.** `/api/storage`, `/api/maintenance`,
  `/api/ratelimits`.
  **Check:** the UI Storage tests pass.
- [x] **7.12 Routes: backups.** `/api/backups`, `/api/backups/file` upload
  and download, streamed.
  **Check:** a 1 GB backup round-trips with flat memory use (< 100 MB).
- [x] **7.13 Routes: Pub/Sub.** `/api/pubsub/events` (SSE bridged from the
  engine stream), channels, publish.
  **Check:** the UI PubSub page receives a published message.
- [x] **7.14 Routes: Connect.** `/api/connection`, `/api/connection/tls`
  (certificates for the engine listener through admin, and for the
  dashboard).
  **Check:** the UI Connect tests pass.
- [x] **7.15 Contract tests.** Generate Go route tests from
  `sdk/dashboard/ui/src/test/server.ts`; run the UI vitest suite against
  Go.
  **Check:** both green.
- [x] **7.16 Manual walkthrough.** Click through every page against Go +
  Rust using the checklist `docs/DASHBOARD_FEATURE_AUDIT.md`.
  **Check:** every checklist item is ticked, or has a new fix step.
