# Phase 11: Other SDKs (7 steps)

> Done 2026-12-22.

> **Transport option (owner, 2026-12-22).** Each SDK accepts the plain `ssdiskdb://` URI with a transport option, `grpc` (default), `http` or `https`, in its own style (keyword argument, option struct, builder), as step 10.4 does for Node. Each step's Check covers it.

> **Performance (plan G.9).** For each backend SDK verify persistent gRPC channel reuse, reconnect and close under concurrent load. Never automatically replay ambiguous writes.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **11.1 Python 1.0.** Add a generated gRPC client for the common data
  contract and route the operation catalog through gRPC by default.
  Keep explicit HTTP compatibility options; version bump,
  `server_version` from handshake and `CHANGELOG`.
  **Check:** the conformance runner's Python gRPC and legacy HTTP suites
  pass against Rust.
- [x] **11.2 Go 1.0.** Add the generated gRPC data client and default
  transport, preserving explicit HTTP compatibility options in
  `go-sdk/` (released from `ssdiskdb-go`).
  **Check:** `go test ./...` plus gRPC and legacy HTTP integration
  against Rust.
- [x] **11.3 Rust SDK gRPC foundation.** Create the standalone `rust-sdk/` crate
  `ssdiskdb`: connection URL parsing, handshake, API-key authentication,
  TLS, wire values, typed errors, and get/set/del/hash/zset using the
  shared data proto with tonic.
  Check the proposed crate name on crates.io. The SDK has no dependency on
  the engine crates, LevelDB, dashboard, or CLI.
  **Check:** unit and integration tests against Rust; inspect the crate
  dependency tree.
- [x] **11.4 Rust SDK gRPC operation catalog.** Finish the data operation
  catalog and client stubs from `proto/ssdiskdb/v1/data.proto`.
  Include documentation, examples and a package build.
  **Check:** add `test/rust/` to the conformance runner; gRPC conformance
  passes against Rust, and the standalone crate packages successfully.
- [x] **11.5 Java SDK gRPC foundation.** Create a standalone Maven library
  in `java-sdk/` (Java 17+). Implement connection URL parsing, handshake,
  API-key authentication, TLS, request timeouts, wire value types and error
  mapping with generated gRPC client stubs from the shared proto.
  Add basic get/set/del integration tests. Verify the intended Maven
  coordinates before packaging.
  **Check:** Maven unit tests and basic gRPC integration against Rust pass.
- [x] **11.6 Java SDK gRPC operation catalog.** Cover the entire data
  operation catalog, including collections, TTL, atomic/CAS, and binary and
  JSON values. Document behavior, errors and usage. Add `test/java/` and
  register the Java gRPC suite in the conformance runner.
  **Check:** Java gRPC conformance passes against Rust, including namespace
  isolation and authentication failure cases.
- [x] **11.7 Java SDK packaging and integration.** Prepare a thin Maven
  JAR with sources, Javadoc and
  examples. The library uses only client dependencies and does not bundle
  the engine, database files, dashboard or CLI.
  **Check:** Java gRPC conformance passes against Rust; Maven package
  builds and the Java JAR can be consumed by a separate sample application.

Both new SDKs are remote-only libraries. Server binaries, native storage
dependencies and administrative tools stay in their own packages. Publishing
is handled by the maintainer after the release checks pass.

All five backend SDKs use the same canonical
`ssdiskdb://<api-key>@<host>/<server-id>` URI and default to gRPC, with
TLS on port 443 for a public hostname without an explicit port. Existing
HTTP compatibility options stay available for Node, Python and Go.
Browser/HTTP clients use REST, and standard Redis clients use RESP on the
Redis listener. Document the URI and credential handling consistently.
