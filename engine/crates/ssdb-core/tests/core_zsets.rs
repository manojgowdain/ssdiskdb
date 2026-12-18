//! Compare sorted-set results and raw index rows with Node 0.5.
mod common;

#[tokio::test]
async fn zsets_match_node() {
    common::run_golden(include_str!("golden/core-zsets.json")).await;
}
