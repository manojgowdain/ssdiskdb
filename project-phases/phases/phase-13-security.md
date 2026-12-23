# Phase 13: Security and operations (1.1+, 7 steps)

> Done 2026-12-24.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **13.1 Hashed API keys.** Engine SQLite schema v2 (keeps the old
  column), with an `up` and a `down` migration and a warning that 0.5
  cannot read v2.
- [x] **13.2 Scopes.** Per-key permissions and namespace rules.
- [x] **13.3 Encrypted secrets.** S3 secret and similar values encrypted
  with a key file.
- [x] **13.4 Per-key request limits.** Using the engine's GCRA.
- [x] **13.5 Audit page.** Dashboard UI for `audit_log`.
- [x] **13.6 Tracing.** OpenTelemetry for engine and dashboard.
- [x] **13.7 HTTPS without a certificate of your own (user, 2026-12-24).**
  `ssdiskdb-dashboard --tls-self-signed` makes a certificate on the first
  start. The engine, the dashboard and the sign-in page warn when other
  computers can reach them without TLS.
  **Check:** certificate tests (trusted by its own file, kept on restart, an
  existing key never overwritten); opened over HTTPS from the Wi-Fi address.
