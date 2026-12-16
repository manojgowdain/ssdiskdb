//! The TTL sweeper against Node 0.5 (`tests/golden/core-sweep.json`, written by
//! `tests/golden/make-core-sweep.cjs` with a batch size of 3): each pass removes the same
//! records and `ttl/` rows, stale rows included, as `TTLEngine.runCleanup`.

mod common;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sweeper_matches_node() {
    common::run_golden(include_str!("golden/core-sweep.json")).await;
}
