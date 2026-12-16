//! String operations against Node 0.5 (`tests/golden/core-strings.json`, written by
//! `tests/golden/make-core-strings.cjs`): setnx, getset, append, strlen and the counters give
//! the same results, the same errors, and leave the same records.

mod common;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn string_operations_match_node() {
    common::run_golden(include_str!("golden/core-strings.json")).await;
}
