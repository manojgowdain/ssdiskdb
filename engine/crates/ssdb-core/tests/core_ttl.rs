//! `Core` TTL operations against Node 0.5 (`tests/golden/core-ttl.json`, written by
//! `tests/golden/make-core-ttl.cjs`): expire, expireat, pexpire, ttl, pttl, persist and
//! lazy expiry give the same results and leave the same records and `ttl/` rows.

mod common;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn core_ttl_matches_node() {
    common::run_golden(include_str!("golden/core-ttl.json")).await;
}
