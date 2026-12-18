//! Step 5.13: the 11 hash operations give the same values, key order, errors and records
//! (one per field, TTL rows included) as Node 0.5 (`golden/make-core-hashes.cjs`).

mod common;

#[tokio::test]
async fn hashes_match_node() {
    common::run_golden(include_str!("golden/core-hashes.json")).await;
}
