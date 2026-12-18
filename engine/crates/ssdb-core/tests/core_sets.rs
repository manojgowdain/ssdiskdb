//! Compare set membership, ordering, TTL and stored bytes against Node 0.5.
mod common;

#[tokio::test]
async fn sets_match_node() {
    common::run_golden(include_str!("golden/core-sets.json")).await;
}

#[tokio::test]
async fn sets_reject_non_arrays() {
    use ssdb_core::core::{Core, CoreError};
    use ssdb_core::value::{Value, encode_payload};
    use ssdb_storage::MemStorage;
    let core = Core::open(MemStorage::new(), Default::default())
        .await
        .unwrap();
    let payload = encode_payload(&Value::Bool(true));
    core.write_record("st:bad", &payload, None, None)
        .await
        .unwrap();
    for err in [
        core.sadd("bad", &[]).await.unwrap_err(),
        core.srem("bad", &[]).await.unwrap_err(),
        core.smembers("bad").await.unwrap_err(),
        core.sismember("bad", &Value::Null).await.unwrap_err(),
        core.scard("bad").await.unwrap_err(),
    ] {
        assert!(
            matches!(err, CoreError::Type(msg) if msg=="WRONGTYPE Operation against a non-set key")
        );
    }
    assert_eq!(
        core.read_record("st:bad").await.unwrap().unwrap().payload,
        payload
    );
}
