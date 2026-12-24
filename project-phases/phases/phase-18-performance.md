# Phase 18: Performance fixes (13 steps; 18.1–18.11 run after 13 and before 14; 18.12–18.13 after 1.0)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md), section G.9.

Google LevelDB stays (G.5). It is already linked into the engine process, so
rewriting it in Rust would save only the call cost (estimated 0–5%). The time
goes into the code around it. The causes below were found by reading the code
on 2026-12-22; the gains are estimates until 18.1 measures them.

Rules for every step: keep the 0.5 record layout, TTL, namespace isolation,
operation order and the requested durability (G.9). Change one thing at a
time and compare with the 18.1 baseline on the same machine, three runs each.
A change with no gain outside the spread of the runs is reverted and
recorded in LOG.md; the step is then done. Update `playwright/` when
behaviour changes.

## A. Measure

- [x] **18.1 Baseline.** `benchmarks/load/`: first version of the compiled Go
  load generator that 14.9 extends. GET (hot, missing), SET, MGET-10 and a
  mix over gRPC and RESP at 1, 8 and 64 connections, `async` and `sync`
  durability, every reply checked. Also time the layers inside the engine:
  direct LevelDB call, `AsyncStorage` call, `Core` call.
  **Check:** three runs agree within the reported spread; numbers, hardware
  and method are in `benchmarks/results-perf.md`.

## B. Quick fixes

- [x] **18.2 Release profile.** `engine/Cargo.toml` has no
  `[profile.release]`. Try `lto = "fat"` and `codegen-units = 1`. Keep
  unwinding: failed storage tasks are reported as errors, not a crash.
  Estimate: 5–15%.
  **Check:** release builds pass in CI on Linux, macOS and Windows; build
  time and gain recorded.
- [x] **18.3 API key checks in memory.** `AuthStore::authenticate`
  (`ssdb-server/src/auth.rs`) runs a SQLite query behind one global lock on
  every gRPC and HTTP request and every signed-in RESP command. Serve it from
  memory and refresh on register, block, unblock, reissue and remove. A
  change that bypasses the engine admin API must still be noticed, or be
  ruled out. Keep the constant-time comparison. Estimate: 1.2–2x with many
  clients.
  **Check:** a test per transport shows that a blocked, reissued or removed
  key is refused on the very next request, also on an open connection;
  corpus auth tests pass.

## C. Storage calls

- [x] **18.4 Fewer thread handoffs: reads.** Every `AsyncStorage` call
  (`ssdb-storage/src/asyncs.rs`) is its own `spawn_blocking`. Compare one
  handoff per operation with running point reads in place, on data in memory
  and on data larger than RAM, and pick by p99 as well as throughput: a slow
  disk read must not stall other clients. Estimate for 18.4 and 18.5
  together: 1.2–2x under load.
  **Check:** full engine tests and conformance; p99 at 64 connections is no
  worse than the baseline at the same request rate (user, 2026-12-24; flooded,
  Redis `MGET` p99 is higher: `benchmarks/results-perf.md`).
- [x] **18.5 Fewer thread handoffs: writes.** The same for operations that
  read and then write (`set` with NX/XX/GET, `incr`, sorted-set members).
  Key locks are still held until the batch is written.
  **Check:** concurrency tests, conformance and restart recovery pass.
- [x] **18.6 `type` stops early.** It loads every field of a hash or sorted
  set to find one live field. Scan in small pages and stop at the first live
  one. Estimate: 10–100x on large collections.
  **Check:** tests with expired fields before the live one; time on a
  100,000-field hash is close to that of a 10-field hash.
- [x] **18.7 `ttl`, `expire` and `del` on large collections.** They list
  every field, then handle fields one by one. Expiry is stored per field, so
  all fields must still be visited: read in pages, combine writes into
  batches and keep each call atomic to other clients.
  **Check:** existing TTL and delete tests, plus a 100,000-field hash with
  time and peak memory below the baseline.

## D. Many clients

- [x] **18.8 Split the global locks.** The value cache and the metrics each
  sit behind one mutex taken on every operation (`cache.rs`, `metrics.rs`).
  Shard the cache and use atomics or per-shard counters. Keep the entry and
  byte limits and the eviction policies.
  **Check:** cache and metrics tests pass; no stale read in a concurrent
  read/write test; gain at 64 connections recorded.
- [x] **18.9 Parallel `sync` writes.** LevelDB already merges waiting writers
  into one log write and one fsync (`DBImpl::BuildBatchGroup`). Measure how
  many writes share an fsync at 1, 8 and 64 connections. Add a write queue in
  the engine only if this shows that grouping is not working.
  **Check:** writes per fsync recorded; if a queue is added, a killed engine
  loses no acknowledged write.

## E. Defaults and result

- [x] **18.10 Settings and defaults.** Expose the LevelDB write buffer size
  (fixed at 4 MiB) as flag, environment variable and config key. Choose
  defaults for the value cache (off), Bloom filters (0 bits) and block cache
  (8 MiB) from measurements, with a RAM limit that suits a small server.
  Filters cover existing files only after compaction: say so in the docs.
  **Check:** config tests; a 0.5 folder opens with the new defaults; docs
  list each setting, its default and when to change it.
- [x] **18.11 Before and after.** Run 18.1 again and write the comparison,
  slower rows included. Hand the result to 14.0, the release gate.
  **Check:** `benchmarks/results-perf.md` has both runs; full engine tests,
  conformance and `cd playwright && npm test` pass.

## F. After 1.0 (changes the data format)

- [ ] **18.12 Design: one record per list and set item.** Today each list or
  set is one record, so adding an item rewrites all of it. Design the new
  layout, the versioned migration and the rollback (G.9), and measure a
  prototype.
  **Check:** the person approves the design document.
- [ ] **18.13 Build it.** Split into sub-steps (18.13a…) from the approved
  design.
  **Check:** migrate, roll back and migrate a copy of a real folder with
  every value unchanged; conformance passes on both layouts.
