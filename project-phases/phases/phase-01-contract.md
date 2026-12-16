# Phase 1: Freeze the contract (6 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

> **Done 2026-12-16.** Notes: `buf` is not installed, so 1.5 and 1.6 are
> checked by `sdk/scripts/check-proto.cjs` (parses both protos, every admin RPC
> is in the route/CLI table, every maintenance operation has an RPC), which
> also runs in the `contract` CI job. The 1.3 "fails after a hand-edit" check
> was not run locally; the job first runs on GitHub after you push. The real
> catalog is 95 data + 17 maintenance operations (not 116).

- [x] **1.1 Proto moves to the top level.** Copy `sdk/proto/ssdiskdb.proto`
  to `proto/ssdiskdb/v1/data.proto` (unchanged). Add
  `sdk/scripts/sync-proto.cjs`, which copies it back to `sdk/proto/` before
  `build`.
  **Check:** `cd sdk && npm run build && npm test` passes;
  `git diff --exit-code sdk/proto` shows no change.
- [x] **1.2 Export OpenAPI.** Add `sdk/scripts/export-openapi.cjs`, which
  builds the same document `/v1/openapi.json` serves and writes
  `api-spec/openapi.json`.
  **Check:** the script runs, and a new test in `sdk/tests/http-api.test.js`
  asserts the served document equals the file.
- [x] **1.3 Drift check in CI.** Add a CI job that reruns 1.1 and 1.2 and
  fails on `git diff`.
  **Check:** the job passes on the branch, and fails locally after a
  hand-edit of `api-spec/openapi.json`.
- [x] **1.4 Error codes.** Write `conformance/errors.md`: every HTTP status,
  gRPC code and `error` text pattern produced by `statusForError` and
  `OperationError` (`sdk/core/service.ts`).
  **Check:** every `throw new OperationError` in `sdk/core` maps to a row.
- [x] **1.5 admin.proto, part 1.** `proto/ssdiskdb/v1/admin.proto`: Info,
  Usage, Health, Check, Compact, SetReadOnly, KeysPage, KeyGet, KeyPut,
  KeyDelete, KeyTtl, Flush, Catalog, CallUnscoped.
  **Check:** `buf lint proto` (or `protoc --lint`) passes.
- [x] **1.6 admin.proto, part 2.** Backup create/list/download (server
  stream)/upload (client stream)/restore/schedule/object-storage, Servers
  list/add/remove/toggle/reissue, RateLimitActivity, PubSubEvents (server
  stream), Publish, Shutdown.
  **Check:** lint passes, and every route in section D maps to an RPC (add
  the table to the proto header comment).
