# Phase 10: Node SDK 1.0, remote client (4 steps)

> **Performance (plan G.9).** Reuse a persistent gRPC channel per backend client. Verify channel reuse, reconnect, explicit close and no duplicate writes after an interrupted response.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **10.1 Separate the client.** A remote-only entry point with no
  `level` or `better-sqlite3` dependency, keeping the `SSDiskDBClient`
  method signatures. The `node-sdk/` package contains only the client,
  transport, types and connection/authentication code. Exclude the engine,
  server, dashboard, CLI, native storage binaries and database files from
  the published package.
  **Check:** inspect `npm pack --dry-run` and the dependency tree to confirm
  the client-only package has no native storage dependencies or bundled
  server, dashboard or CLI.
- [x] **10.2 New `connect()`.** `connect("ssdiskdb://<api-key>@<host>/<server-id>")`
  selects gRPC by default in server runtimes. Public hostnames without
  a port use TLS on 443; support explicit direct/local gRPC endpoints
  and the existing transport aliases for migration. Browser integrations
  use the public REST API. Redact credentials in diagnostics.
  `connect("./folder")`
  and `new SSDiskDB()` throw an error linking to the upgrade guide (J-3:
  embedded mode is dropped).
  **Check:** unit tests for URI parsing, default gRPC transport, TLS,
  legacy URI aliases, and the embedded-mode error.
- [x] **10.3 Runtimes.** The remote tests, Deno and Bun runtime tests run
  against the Rust server using the canonical SDK URI and gRPC.
  **Check:** green across Node, Bun and Deno. The standalone browser/HTTP
  REST examples work with the REST API.
- [ ] **10.4 Transport option (owner, 2026-12-22).** `connect(uri, { type:
  "grpc" | "http" | "https" })` on the plain `ssdiskdb://` URI (plan G.3):
  gRPC by default in Node, Bun and Deno with no `+grpc` needed; `http` and
  `https` use the REST API on port 8971. In a browser the default is
  `https` (`http` for loopback) and `type: "grpc"` throws a clear error.
  The `ssdiskdb+…://` aliases keep working; a `type` that disagrees with an
  alias is an error. README, upgrade guide and docs show the option, and
  the Redis section shows `redis://`/`rediss://` for Redis clients.
  **Check:** unit tests for each `type`, the browser default and refusal,
  alias conflicts; the runtime test (10.3) also runs with `type: "http"`
  on Node, Bun and Deno against the Rust server; a browser bundle test
  reads and writes over HTTP.
