//! Stream comparison against Node 0.5.
mod common;
#[tokio::test]
async fn streams_match_node() {
    common::run_golden(include_str!("golden/core-streams.json")).await;
}
