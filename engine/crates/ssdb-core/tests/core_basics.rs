//! `Core` get / set / del / exists against Node 0.5 (`tests/golden/core-basics.json`,
//! written by `tests/golden/make-core-basics.cjs`): the same script of calls, with the same
//! clock, gives the same results and leaves the same records, byte for byte.

mod common;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn core_basics_match_node() {
    common::run_golden(include_str!("golden/core-basics.json")).await;
}
