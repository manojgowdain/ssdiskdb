//! Step 5.11: `scan`, `streamScan`, `scanKeys`, `getAllKeys` and `getAllKeysPage` give the
//! same pages, cursor strings and errors as Node 0.5 (`golden/make-core-scans.cjs`).

mod common;

#[tokio::test]
async fn scans_match_node() {
    common::run_golden(include_str!("golden/core-scans.json")).await;
}
