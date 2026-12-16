# Phase 10: Node SDK 1.0, remote client (3 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [ ] **10.1 Separate the client.** A remote-only entry point with no
  `level` or `better-sqlite3` dependency, keeping the `SSDiskDBClient`
  method signatures.
  **Check:** `npm pack` of the client has no native dependencies.
- [ ] **10.2 New `connect()`.** `connect(uri)` works; `connect("./folder")`
  and `new SSDiskDB()` throw an error linking to the upgrade guide (J-3:
  embedded mode is dropped).
  **Check:** unit tests for both paths.
- [ ] **10.3 Runtimes.** The remote tests, Deno and Bun runtime tests run
  against the Rust server.
  **Check:** green.
