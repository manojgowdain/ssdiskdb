# Phase 4: Rust LevelDB binding (11 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **4.1 Vendor LevelDB.** Git submodules `google/leveldb` at tag `1.23`
  and `google/snappy` at a pinned tag, under
  `engine/crates/ssdb-leveldb-sys/`. `build.rs` builds both with the
  `cmake` crate, with `HAVE_SNAPPY` forced on.
  **Check:** a test calls `leveldb_major_version()==1` and
  `leveldb_minor_version()==23`.
- [x] **4.2 Raw FFI declarations.** `extern "C"` declarations for the
  `leveldb/c.h` functions used (open, close, put, get, delete, write,
  writebatch, iterators, snapshots, readoptions, writeoptions, options,
  compact_range, property_value, repair_db, destroy_db, free).
  **Check:** a raw open/put/get/close smoke test passes.
- [x] **4.3 Safe `Db` handle.** `Db::open(path, &Options) -> Result<Arc<Db>>`,
  `get/put/delete`, `Error` from `errptr` (always freed with `leveldb_free`),
  `Drop` closes.
  **Check:** tests for open, missing folder, the LOCK conflict on a second
  open, and get/put/delete.
- [x] **4.4 Write batches.** `WriteBatch` put/delete/clear and
  `Db::write(&batch, sync: bool)`.
  **Check:** a test shows a batch is all-or-nothing, plus a sync write test.
- [x] **4.5 Iterators and snapshots.** `Snapshot` (holds `Arc<Db>`) and
  `Iter` with seek, next, prev and a range; it borrows its snapshot.
  **Check:** range tests over bytewise order (including `EF BF BF` and
  `F0…` keys), and a snapshot that does not see later writes.
- [ ] **4.6 Maintenance calls.** `compact_range`, `property("leveldb.stats")`,
  `repair(path)`, `destroy(path)`.
  **Check:** a test for each.
- [ ] **4.7 Storage trait.** `ssdb-storage::Storage` (get, multi_get,
  write, iter, snapshot, compact, property) and `LevelStorage`. Blocking
  calls are wrapped for async (`spawn_blocking`).
  **Check:** trait tests pass on `LevelStorage`.
- [ ] **4.8 In-memory storage.** `MemStorage` (a `BTreeMap` with
  snapshots). One shared test suite runs against both implementations.
  **Check:** `cargo test -p ssdb-storage` runs every test twice.
- [ ] **4.9 Corpus read gate.** `ssdb-compat dump <folder>` prints the
  same format as `dump-corpus.cjs`.
  **Check:** `diff <(ssdb-compat dump corpus/v0.5-full) corpus/v0.5-full.dump`
  is empty. **This proves snappy works.**
- [ ] **4.10 Rollback gate.** Script `conformance/rollback-gate.sh`: copy
  the corpus, let Rust write 1,000 keys and close, then reopen with Node
  0.5 and run the 2.1 suite.
  **Check:** the script exits 0.
- [ ] **4.11 Crash test and three operating systems.** A test that kills a
  child process in the middle of batches, reopens, and checks every batch
  is all or nothing. CI runs phase 4 tests on all three OSes.
  **Check:** CI is green on Linux, macOS and Windows.
