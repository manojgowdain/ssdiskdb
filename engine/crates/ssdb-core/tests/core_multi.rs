//! Step 5.12: `mget`, `mset`, `msetnx`, `mdelete` and `batch` give the same counts, values,
//! errors and records (TTL rows included) as Node 0.5 (`golden/make-core-multi.cjs`).

mod common;

#[tokio::test]
async fn multi_key_ops_match_node() {
    common::run_golden(include_str!("golden/core-multi.json")).await;
}
