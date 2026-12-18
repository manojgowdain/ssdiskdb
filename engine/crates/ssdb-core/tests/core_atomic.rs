//! Atomic requests and CAS compared with Node, including concurrent writers.
mod common;

use ssdb_core::core::{Core, SetOptions};
use ssdb_core::value::Value;
use ssdb_storage::MemStorage;
use std::sync::Arc;

#[tokio::test]
async fn atomic_matches_node() {
    common::run_golden(include_str!("golden/core-atomic.json")).await;
}

#[tokio::test]
async fn cas_concurrent_writers() {
    let core = Arc::new(
        Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap(),
    );
    core.set("version", &Value::Number(1.0), &SetOptions::default())
        .await
        .unwrap();
    let mut tasks = Vec::new();
    for i in 0..50 {
        let core = core.clone();
        tasks.push(tokio::spawn(async move {
            core.cas(
                "version",
                &Value::Number(1.0),
                &Value::Number(100.0 + i as f64),
                None,
            )
            .await
            .unwrap()
        }));
    }
    let mut winners = 0;
    for task in tasks {
        if task.await.unwrap() {
            winners += 1;
        }
    }
    assert_eq!(winners, 1);

    core.set("counter", &Value::Number(0.0), &SetOptions::default())
        .await
        .unwrap();
    let mut tasks = Vec::new();
    for _ in 0..40 {
        let core = core.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                let current = core.get("counter").await.unwrap().unwrap();
                let Value::Number(n) = current else {
                    panic!("not a number")
                };
                if core
                    .cas("counter", &current, &Value::Number(n + 1.0), None)
                    .await
                    .unwrap()
                {
                    break;
                }
            }
        }));
    }
    for task in tasks {
        task.await.unwrap();
    }
    assert_eq!(
        core.get("counter").await.unwrap(),
        Some(Value::Number(40.0))
    );
}
