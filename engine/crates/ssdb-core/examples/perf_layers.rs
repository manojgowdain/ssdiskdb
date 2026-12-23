//! Checked hot point-operation timing of LevelDB, AsyncStorage and Core.
use ssdb_core::{
    core::{Core, CoreOptions, SetOptions},
    keys,
    value::Value,
};
use ssdb_storage::{AsyncStorage, Batch, LevelStorage, leveldb::Options};
use std::time::Instant;

fn report(layer: &str, op: &str, sync: bool, run: usize, elapsed: f64, mut times: Vec<f64>) {
    times.sort_by(f64::total_cmp);
    let count = times.len();
    let percentile = |p: f64| times[(p * count as f64).ceil() as usize - 1];
    println!(
        "{}",
        serde_json::json!({"layer":layer,"operation":op,"sync":sync,"run":run,"requests":count,"seconds":elapsed,"opsPerSecond":count as f64/elapsed,"p50Ms":percentile(0.50),"p95Ms":percentile(0.95),"p99Ms":percentile(0.99)})
    );
}

#[tokio::main]
async fn main() {
    let count = std::env::var("SSDB_LAYER_COUNT")
        .ok()
        .map(|n| n.parse::<usize>().expect("positive count"))
        .unwrap_or(10_000);
    assert!(count > 0);
    let value = Value::String("v".repeat(64));
    let full = keys::storage_key("s", "hot", None).into_bytes();
    for run in 1..=3 {
        for sync in [false, true] {
            let folder = tempfile::tempdir().unwrap();
            let options = CoreOptions {
                sync,
                ..Default::default()
            };
            let core = Core::open_level(folder.path(), options.clone(), Options::default())
                .await
                .unwrap();
            core.set("hot", &value, &SetOptions::default())
                .await
                .unwrap();
            drop(core);
            let storage = LevelStorage::open(folder.path(), &Options::default()).unwrap();
            let raw = storage.db().get(&full).unwrap().unwrap();
            let storage = AsyncStorage::new(storage);
            for layer in ["leveldb", "async-storage"] {
                for op in ["get", "set"] {
                    let mut times = Vec::with_capacity(count);
                    let start = Instant::now();
                    for _ in 0..count {
                        let begin = Instant::now();
                        match (layer, op) {
                            ("leveldb", "get") => assert_eq!(
                                storage.inner().db().get(&full).unwrap().as_deref(),
                                Some(raw.as_slice())
                            ),
                            ("leveldb", "set") => {
                                storage.inner().db().put(&full, &raw, sync).unwrap()
                            }
                            ("async-storage", "get") => assert_eq!(
                                storage.get(full.clone()).await.unwrap().as_deref(),
                                Some(raw.as_slice())
                            ),
                            ("async-storage", "set") => {
                                let mut batch = Batch::new();
                                batch.put(full.clone(), raw.clone());
                                storage.write(batch, sync).await.unwrap();
                            }
                            _ => unreachable!(),
                        }
                        times.push(begin.elapsed().as_secs_f64() * 1000.0);
                    }
                    report(layer, op, sync, run, start.elapsed().as_secs_f64(), times);
                    assert_eq!(storage.get(full.clone()).await.unwrap(), Some(raw.clone()));
                }
            }
            drop(storage);
            let core = Core::open_level(folder.path(), options, Options::default())
                .await
                .unwrap();
            for op in ["get", "set"] {
                let mut times = Vec::with_capacity(count);
                let start = Instant::now();
                for _ in 0..count {
                    let begin = Instant::now();
                    if op == "get" {
                        assert_eq!(core.get("hot").await.unwrap(), Some(value.clone()));
                    } else {
                        assert_eq!(
                            core.set("hot", &value, &SetOptions::default())
                                .await
                                .unwrap(),
                            Value::Number(1.0)
                        );
                    }
                    times.push(begin.elapsed().as_secs_f64() * 1000.0);
                }
                report("core", op, sync, run, start.elapsed().as_secs_f64(), times);
                assert_eq!(core.get("hot").await.unwrap(), Some(value.clone()));
            }
        }
    }
}
