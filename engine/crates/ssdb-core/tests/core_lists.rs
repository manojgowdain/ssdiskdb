//! List behavior and single-record storage compared with Node 0.5.
mod common;

use ssdb_core::core::{Core, CoreError};
use ssdb_core::value::{Value, encode_payload};
use ssdb_storage::MemStorage;

#[tokio::test]
async fn lists_match_node() {
    common::run_golden(include_str!("golden/core-lists.json")).await;
}

#[tokio::test]
async fn lists_reject_non_array_records() {
    let core = Core::open(MemStorage::new(), Default::default())
        .await
        .unwrap();
    let payload = encode_payload(&Value::Bool(true));
    core.write_record("l:bad", &payload, None, None)
        .await
        .unwrap();
    for err in [
        core.lpush("bad", &[]).await.unwrap_err(),
        core.rpush("bad", &[]).await.unwrap_err(),
        core.lpop("bad").await.unwrap_err(),
        core.rpop("bad").await.unwrap_err(),
        core.llen("bad").await.unwrap_err(),
        core.lindex("bad", 0.0).await.unwrap_err(),
        core.lrange("bad", 0.0, -1.0).await.unwrap_err(),
    ] {
        assert!(
            matches!(err, CoreError::Type(msg) if msg == "WRONGTYPE Operation against a non-list key")
        );
    }
    assert_eq!(
        core.read_record("l:bad").await.unwrap().unwrap().payload,
        payload
    );
}
