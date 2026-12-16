# Phase 11: Other SDKs (4 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [ ] **11.1 Python 1.0.** Version bump, `server_version` from handshake,
  `CHANGELOG`.
  **Check:** the conformance runner's Python suite against Rust.
- [ ] **11.2 Go 1.0.** The same for `go-sdk/` (released from
  `ssdiskdb-go`).
  **Check:** `go test ./...` plus integration against Rust.
- [ ] **11.3 Rust SDK over HTTP.** `rust-sdk/` crate `ssdiskdb`: connection
  URL parsing, handshake, and get/set/del/hash/zset over `/api/rpc`.
  **Check:** integration tests against Rust.
- [ ] **11.4 Rust SDK over gRPC.** The rest of the catalog and a gRPC
  transport (tonic).
  **Check:** the conformance runner gets a Rust suite and it is green.
