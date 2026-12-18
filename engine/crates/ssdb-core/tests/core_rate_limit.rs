//! Rate limiting parity and contention.
mod common;

use ssdb_core::{core::Core, value::Value};
use ssdb_storage::MemStorage;
use std::sync::Arc;

#[tokio::test]
async fn rate_limit_matches_node() {
    common::run_golden(include_str!("golden/core-rate-limit.json")).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn rate_limit_serializes_a_burst() {
    let core = Arc::new(
        Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap(),
    );
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..64 {
        let core = core.clone();
        tasks.spawn(async move {
            let options = Value::Object(vec![
                ("limit".into(), Value::Number(1.0)),
                ("period".into(), Value::Number(60000.0)),
                ("burst".into(), Value::Number(7.0)),
            ]);
            core.rate_limit("shared", &options).await.unwrap()
        });
    }
    let mut allowed = 0;
    while let Some(result) = tasks.join_next().await {
        let Value::Object(fields) = result.unwrap() else {
            panic!()
        };
        if fields.contains(&("allowed".into(), Value::Bool(true))) {
            allowed += 1;
        }
    }
    assert_eq!(allowed, 7);
}
