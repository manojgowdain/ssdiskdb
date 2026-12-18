//! HyperLogLog compatibility with Node 0.5.
mod common;

#[tokio::test]
async fn pf_matches_node() {
    common::run_golden(include_str!("golden/core-pf.json")).await;
}
