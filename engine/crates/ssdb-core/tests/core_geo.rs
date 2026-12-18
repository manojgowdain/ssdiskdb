//! Geo command and record compatibility with Node 0.5.
mod common;
#[tokio::test]
async fn geo_matches_node() {
    common::run_golden(include_str!("golden/core-geo.json")).await;
}
