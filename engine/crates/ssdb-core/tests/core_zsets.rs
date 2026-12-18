//! Compare sorted-set results and raw index rows with Node 0.5.
mod common;

#[tokio::test]
async fn zsets_match_node() {
    common::run_golden(include_str!("golden/core-zsets.json")).await;
}

#[tokio::test]
async fn zset_ranges_match_node() {
    common::run_golden(include_str!("golden/core-zranges.json")).await;
}

#[tokio::test]
async fn zset_ties_across_pages() {
    use ssdb_core::{core::Core, value::Value};
    use ssdb_storage::MemStorage;
    let core = Core::open(MemStorage::new(), Default::default())
        .await
        .unwrap();
    let mut expected = Vec::new();
    for i in 0..513 {
        let key = format!("k{i:03}");
        core.zset("ties", &key, 1.0, None).await.unwrap();
        expected.push(Value::String(key));
    }
    assert_eq!(
        core.zrange("ties", 0.0, -1.0, false).await.unwrap(),
        expected
    );
    expected.reverse();
    assert_eq!(
        core.zrevrange("ties", 0.0, -1.0, false).await.unwrap(),
        expected
    );
    let one = Value::Number(1.0);
    assert_eq!(
        core.zremrangebyscore("ties", &one, &one).await.unwrap(),
        513
    );
    assert_eq!(core.zcard("ties").await.unwrap(), 0);
}
