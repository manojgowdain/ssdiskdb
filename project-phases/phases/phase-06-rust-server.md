# Phase 6: Rust server (21 steps)

> Done 2026-12-20.

> **Performance (plan G.9).** Expose engine samples through authenticated admin RPCs. In 6.20 compare cache, Bloom filter, batch and persistent gRPC settings under real load. Save measurements and correctness checks in benchmarks/results.md.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **6.1 Server skeleton.** Binary `ssdiskdb-server`: config from TOML,
  `SSDISKDB_*` env vars and flags (same names as `ssdiskdb start`),
  logging, graceful shutdown on SIGTERM/Ctrl-C.
  **Check:** it starts, logs, stops cleanly, and closes LevelDB.
- [x] **6.2 Auth store.** `rusqlite` (bundled) opens
  `<folder>/ssdiskdb-config.sqlite`: WAL, busy timeout 5000, refuses
  `user_version > 1`, never migrates. Port of `authenticateRemote`
  (claimed ID or IP, blocked servers, constant-time compare).
  **Check:** tests against the 2.6 SQLite corpus.
- [x] **6.3 Catalog and scoping.** The 95-operation data table and the 17 admin operations (name, readOnly,
  confirmation) generated from `api-spec/openapi.json`, plus the port of
  `scopedClient` (namespace prefix, fails closed).
  **Check:** a test that the table equals the Node catalog, plus namespace
  isolation tests.
- [x] **6.4 Wire format.** `$ssdb` tag encode/decode (`sdk/core/wire-json.ts`).
  **Check:** golden round-trips from Node.
- [x] **6.5 Health and metrics.** HTTP (axum) `/health` and `/metrics` with
  `SSDISKDB_METRICS_TOKEN`.
  **Check:** `curl` both; the token is enforced.
- [x] **6.6 HTTP RPC.** `/api/handshake`, `/api/heartbeat`, `/api/rpc`.
  **Check:** `python-sdk` integration tests pass against Rust.
- [x] **6.7 REST `/v1`.** `POST /v1/<op>`, `GET` read routes, `/v1/kv/<key>`,
  `/v1/openapi.json` (served from `api-spec/`). REST is the public HTTP
  interface for browser and other HTTP clients. Provide configurable CORS
  for permitted browser origins and preserve API-key and server-ID scoping.
  **Check:** `test/cli/http.sh` passes against Rust; test browser
  preflight, permitted origins and namespace authentication.
- [x] **6.8 Errors.** The status and `error` mapping from
  `conformance/errors.md`.
  **Check:** an error-table test that runs against both Node and Rust.
- [x] **6.9 HTTPS.** TLS from the key and certificate files (rustls).
  **Check:** `sdk/tests/https.test.js` scenarios pass against Rust.
- [x] **6.10 gRPC typed RPCs.** tonic server for `data.proto` (Handshake …
  Flush).
  **Check:** Node gRPC client tests (`sdk/tests/grpc.test.js`, remote part)
  pass against Rust.
- [x] **6.11 gRPC `Call` and `StreamScan`.** Generic call, streaming scan,
  TLS, API key metadata. gRPC is the default backend SDK transport.
  Support a TLS HTTP/2 ingress for the canonical
  `ssdiskdb://<api-key>@<host>/<server-id>` URI without a public port
  suffix (REST and gRPC on HTTPS port 443, routed to engine ports 8971
  and 8972). Keep direct local listeners and HTTP compatibility routes.
  **Check:** Bun and Deno gRPC runtime tests pass; REST and gRPC work
  through a test TLS ingress at the same hostname.
- [x] **6.12 Admin listener, part 1.** Unix socket (or loopback +
  `admin.token`, mode 0600). Info, Usage, Health, Check, Compact,
  SetReadOnly, KeysPage/Get/Put/Delete/Ttl, Flush, Catalog, CallUnscoped.
  **Check:** `grpcurl` calls each RPC; calls without a token are refused.
- [x] **6.13 Admin listener, part 2.** Backups (streams), Servers
  management (only the engine writes `servers`), RateLimitActivity,
  PubSubEvents, Publish, Shutdown.
  **Check:** a backup downloaded over admin verifies with Node `verify`.
- [x] **6.14 0.x CLI compatibility.** Write `control_endpoint` and serve
  the loopback `/call` channel (`sdk/core/control.ts`).
  **Check:** the Node 0.5 CLI `ssdiskdb db call get '["k"]'` works against
  the Rust server.
- [x] **6.15 RESP, part 1.** RESP2/RESP3 parser and writer; HELLO, AUTH,
  PING, CLIENT, INFO, SELECT, QUIT.
  **Check:** `redis-cli PING` and `HELLO 3`.
- [x] **6.16 RESP, part 2.** Command table for strings, keys, TTL and
  hashes (`sdk/core/resp/commands.ts`).
  **Check:** the matching part of `sdk/tests/redis-compat.test.js` passes.
- [x] **6.17 RESP, part 3.** Collections (`resp/collections.ts`), SCAN
  family, per-connection MULTI/EXEC, TLS and mTLS. Standard Redis clients
  connect to the separate RESP TCP listener using server ID and API key.
  **Check:** the whole `redis-compat` and `redis-client` tests pass, and
  Bun RedisClient works. Verify the same namespace can read and write
  values through REST, gRPC and RESP, and other namespaces cannot access them.
- [x] **6.18 Conformance: Node suites.** Run `conformance/run.sh` against
  Rust and fix failures.
  **Check:** test/node and test/shared are all green.
- [x] **6.19 Conformance: every language.** Python, Go, Bun and Deno suites.
  **Check:** the whole runner is green with no change to the suites.
- [x] **6.20 Benchmarks.** `benchmarks/` runs the same load against Node and
  Rust, and the results go into `benchmarks/results.md`.
  **Check:** Rust is equal or faster on every row (otherwise add a fix
  step). Measured 29/36 rows at or above Node; all 24 cache-enabled
  comparisons passed. Seven cache-disabled rows are tracked as 14.0,
  the performance-parity gate before release packaging.
- [x] **6.21 Offline mode.** `ssdiskdb-server repair --path` and
  `restore --path <file>` on a stopped folder.
  **Check:** repair a deliberately damaged copy of the corpus; restore the
  corpus backup.
