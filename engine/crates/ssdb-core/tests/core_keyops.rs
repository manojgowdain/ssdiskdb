//! Key operations against Node 0.5 (`tests/golden/core-keyops.json`, written by
//! `tests/golden/make-core-keyops.cjs`): type, rename, renamenx, keys with globs, randomkey,
//! dbsize and flushall give the same results and leave the same records.

mod common;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn key_operations_match_node() {
    common::run_golden(include_str!("golden/core-keyops.json")).await;
}
