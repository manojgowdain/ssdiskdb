# Phase 3: Workspace scaffolding (2 steps)

> Done 2026-12-16.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **3.1 Cargo workspace.** `engine/Cargo.toml` (workspace) with empty
  crates `ssdb-leveldb-sys`, `ssdb-storage`, `ssdb-core`, `ssdb-server`,
  `ssdb-compat`. CI job: `cargo fmt --check`, `clippy -D warnings`, `test`
  on Linux, macOS and Windows.
  **Check:** `cd engine && cargo test` passes and the CI job is green.
- [x] **3.2 Go modules.** `dashboard/go.mod` (`cmd/ssdiskdb-dashboard`),
  `cli/go.mod` (`cmd/ssdiskdb`), each printing its version. CI: `go vet`,
  `go test ./...` and `golangci-lint`.
  **Check:** `go test ./...` passes in both, and CI is green.
