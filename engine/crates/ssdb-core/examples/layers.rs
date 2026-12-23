//! Times one storage operation at each layer of the engine (step 18.1): the direct
//! LevelDB call, the same call through `AsyncStorage`, and the whole `Core` operation, with
//! 1, 8 and 64 callers. Then times whole-key operations on a small and a large hash, with
//! the peak of the Rust heap. One JSON line per result; all data is in a temporary folder.
//!
//! `cargo run --release -p ssdb-core --example layers [-- layers|large]`
use ssdb_core::{
    codec::encode_record,
    core::Core,
    keys::storage_key,
    value::{Value, encode_payload},
};
use ssdb_storage::{Batch, LevelStorage, Storage, leveldb::Options};
use std::{
    alloc::{GlobalAlloc, Layout, System},
    future::Future,
    hint::black_box,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicIsize, Ordering::Relaxed},
    },
    time::{Duration, Instant},
};

/// The system allocator, counting live bytes and their peak.
struct Counting;
static LIVE: AtomicIsize = AtomicIsize::new(0);
static PEAK: AtomicIsize = AtomicIsize::new(0);
static TRACK: AtomicBool = AtomicBool::new(false);
// SAFETY: every call goes to `System` unchanged; only counters are added.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if TRACK.load(Relaxed) {
            let size = layout.size() as isize;
            PEAK.fetch_max(LIVE.fetch_add(size, Relaxed) + size, Relaxed);
        }
        // SAFETY: the caller's contract is passed on.
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if TRACK.load(Relaxed) {
            LIVE.fetch_sub(layout.size() as isize, Relaxed);
        }
        // SAFETY: the caller's contract is passed on.
        unsafe { System.dealloc(ptr, layout) }
    }
}
#[global_allocator]
static ALLOCATOR: Counting = Counting;

const KEYS: usize = 100_000;
const TIME: Duration = Duration::from_millis(1500);

fn name(i: usize) -> String {
    format!("bench:{i:08}")
}
fn next(seed: &mut u64) -> usize {
    // xorshift64: cheap and good enough to pick keys.
    *seed ^= *seed << 13;
    *seed ^= *seed >> 7;
    *seed ^= *seed << 17;
    *seed as usize % KEYS
}
fn record() -> Vec<u8> {
    encode_record(&encode_payload(&Value::String("v".repeat(100))), None)
}
fn report(layer: &str, op: &str, callers: usize, ops: usize, took: Duration) {
    let per_second = ops as f64 / took.as_secs_f64();
    println!(
        "{{\"layer\":\"{layer}\",\"op\":\"{op}\",\"callers\":{callers},\"perSecond\":{per_second:.0},\"usPerOp\":{:.3}}}",
        took.as_secs_f64() * 1e6 * callers as f64 / ops as f64
    );
}

fn threads(layer: &str, op: &str, callers: usize, f: impl Fn(&str) + Sync) {
    let start = Instant::now();
    let ops: usize = std::thread::scope(|scope| {
        let all: Vec<_> = (0..callers)
            .map(|t| {
                let f = &f;
                scope.spawn(move || {
                    let (mut seed, mut n) = (t as u64 + 1, 0);
                    while start.elapsed() < TIME {
                        f(&name(next(&mut seed)));
                        n += 1;
                    }
                    n
                })
            })
            .collect();
        all.into_iter().map(|t| t.join().unwrap()).sum()
    });
    report(layer, op, callers, ops, start.elapsed());
}

async fn tasks<F: Future<Output = ()> + Send>(
    layer: &str,
    op: &str,
    callers: usize,
    f: impl Fn(String) -> F + Clone + Send + 'static,
) {
    let start = Instant::now();
    let mut set = tokio::task::JoinSet::new();
    for t in 0..callers {
        let f = f.clone();
        set.spawn(async move {
            let (mut seed, mut n) = (t as u64 + 1, 0usize);
            while start.elapsed() < TIME {
                f(name(next(&mut seed))).await;
                n += 1;
            }
            n
        });
    }
    let mut ops = 0;
    while let Some(n) = set.join_next().await {
        ops += n.unwrap();
    }
    report(layer, op, callers, ops, start.elapsed());
}

async fn layers(core: &Arc<Core<LevelStorage>>) {
    let level = core.storage().inner().clone();
    for page in (0..KEYS).collect::<Vec<_>>().chunks(1000) {
        let mut batch = Batch::new();
        for i in page {
            batch.put(storage_key("s", &name(*i), None), record());
        }
        level.write(&batch, false).unwrap();
    }
    // Move the data from the memtable into tables, as after a restart.
    core.compact().await.unwrap();
    for callers in [1, 8, 64] {
        threads("leveldb", "get", callers, |key| {
            let key = storage_key("s", key, None);
            assert!(black_box(level.get(key.as_bytes()).unwrap()).is_some());
        });
        let store = core.storage().clone();
        tasks("async", "get", callers, move |key| {
            let store = store.clone();
            async move {
                let key = storage_key("s", &key, None);
                assert!(black_box(store.get(key.into_bytes()).await.unwrap()).is_some());
            }
        })
        .await;
        let db = core.clone();
        tasks("core", "get", callers, move |key| {
            let db = db.clone();
            async move { assert!(black_box(db.get(&key).await.unwrap()).is_some()) }
        })
        .await;
    }
    for callers in [1, 8, 64] {
        threads("leveldb", "set", callers, |key| {
            let mut batch = Batch::new();
            batch.put(storage_key("s", key, None), record());
            level.write(&batch, false).unwrap();
        });
        let store = core.storage().clone();
        tasks("async", "set", callers, move |key| {
            let store = store.clone();
            async move {
                let mut batch = Batch::new();
                batch.put(storage_key("s", &key, None), record());
                store.write(batch, false).await.unwrap();
            }
        })
        .await;
        let db = core.clone();
        tasks("core", "set", callers, move |key| {
            let db = db.clone();
            async move {
                let value = Value::String("v".repeat(100));
                db.set(&key, &value, &Default::default()).await.unwrap();
            }
        })
        .await;
        let db = core.clone();
        tasks("core", "incr", callers, move |key| {
            let db = db.clone();
            async move {
                db.incr(&format!("n:{key}"), 1.).await.unwrap();
            }
        })
        .await;
    }
}

async fn timed<T>(op: &str, fields: usize, f: impl Future<Output = T>) -> T {
    LIVE.store(0, Relaxed);
    PEAK.store(0, Relaxed);
    TRACK.store(true, Relaxed);
    let start = Instant::now();
    let out = f.await;
    let took = start.elapsed();
    TRACK.store(false, Relaxed);
    println!(
        "{{\"op\":\"{op}\",\"fields\":{fields},\"ms\":{:.3},\"peakHeapKiB\":{}}}",
        took.as_secs_f64() * 1000.,
        PEAK.load(Relaxed) / 1024
    );
    out
}

async fn large(core: &Arc<Core<LevelStorage>>) {
    for fields in [10, KEYS] {
        let key = format!("hash{fields}");
        for page in (0..fields).collect::<Vec<_>>().chunks(1000) {
            let mut batch = Batch::new();
            for i in page {
                batch.put(storage_key("h", &key, Some(&name(*i))), record());
            }
            core.storage().write(batch, false).await.unwrap();
        }
        let kind = timed("type", fields, core.key_type(&key)).await.unwrap();
        assert_eq!(kind, "hash");
        assert_eq!(timed("ttl", fields, core.ttl(&key)).await.unwrap(), -1);
        assert!(
            timed("expire", fields, core.expire(&key, 1e9))
                .await
                .unwrap()
        );
        let left = timed("ttl-expiring", fields, core.ttl(&key)).await.unwrap();
        assert!(left > 0);
        assert!(timed("persist", fields, core.persist(&key)).await.unwrap());
        let everything = Default::default();
        let gone = timed("del", fields, core.del(&key, &everything));
        assert_eq!(gone.await.unwrap(), 1);
        assert_eq!(core.key_type(&key).await.unwrap(), "none");
    }
}

#[tokio::main]
async fn main() {
    let only = std::env::args().nth(1);
    let folder = tempfile::tempdir().unwrap();
    let core = Core::open_level(folder.path(), Default::default(), Options::default())
        .await
        .map(Arc::new)
        .unwrap();
    if only.as_deref() != Some("large") {
        layers(&core).await;
    }
    if only.as_deref() != Some("layers") {
        large(&core).await;
    }
}
