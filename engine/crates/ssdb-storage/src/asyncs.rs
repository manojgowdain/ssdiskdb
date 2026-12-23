//! Async access to any [`Storage`].
//!
//! Handing a call to tokio's blocking thread pool costs several times what a small LevelDB
//! call takes, so small calls run in place, on the runtime's own thread (steps 18.4, 18.5).
//! Such a call can still be slow: a read that misses the file system cache, a write that waits
//! for a compaction. So at most half of the runtime's threads may be inside one at any moment;
//! the calls beyond that go to the pool, and the other half keeps serving everything else.
//! Scans without a small limit, `sync` writes and compactions always go to the pool.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::{Batch, BatchOp, Direction, Entry, Error, ErrorKind, KeyRange, Result, Storage};

type Staged = BTreeMap<Vec<u8>, Option<Vec<u8>>>;

tokio::task_local! {
    /// Writes staged by [`staged`]: a key maps to its new value, or `None` when deleted.
    static STAGED: RefCell<Staged>;
}

/// Whether the running task stages its writes (inside [`staged`]).
pub fn staging() -> bool {
    STAGED.try_with(|_| ()).is_ok()
}

/// Runs `f` with every [`AsyncStorage::write`] of this task staged in memory instead of
/// written, and every read seeing the staged writes over the store. Returns `f`'s output and
/// the staged writes as one batch, for the caller to write atomically (or drop). Used by
/// `MULTI`/`EXEC` (step 12.8). Snapshot reads (`StorageSnapshot::get`) do not see them.
pub async fn staged<T>(f: impl Future<Output = T>) -> (T, Batch) {
    STAGED
        .scope(RefCell::new(BTreeMap::new()), async move {
            let out = f.await;
            let batch = STAGED.with(|s| {
                let mut batch = Batch::new();
                for (key, value) in s.borrow().iter() {
                    match value {
                        Some(v) => batch.put(key.clone(), v.clone()),
                        None => batch.delete(key.clone()),
                    };
                }
                batch
            });
            (out, batch)
        })
        .await
}

fn staged_get(key: &[u8]) -> Option<Option<Vec<u8>>> {
    STAGED
        .try_with(|s| s.borrow().get(key).cloned())
        .ok()
        .flatten()
}

/// The most keys, entries or batch operations a call may have to run in place.
const SMALL: usize = 32;
/// The most bytes a batch may have to be written in place.
const SMALL_BYTES: usize = 64 << 10;

/// A call running in place; counted until it is dropped.
struct InPlace<'a>(&'a AtomicUsize);

impl<'a> InPlace<'a> {
    /// `None` when half of this runtime's threads are already in such calls (always, on a
    /// runtime with one thread).
    fn enter(active: &'a AtomicUsize) -> Option<Self> {
        let limit = tokio::runtime::Handle::current().metrics().num_workers() / 2;
        let call = Self(active);
        (active.fetch_add(1, Ordering::Relaxed) < limit).then_some(call)
    }
}

impl Drop for InPlace<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Wraps a [`Storage`] so async code can call it without blocking the reactor (see the
/// module's documentation). Cheap to clone.
#[derive(Debug)]
pub struct AsyncStorage<S: Storage> {
    inner: Arc<S>,
    /// Calls running in place right now.
    in_place: Arc<AtomicUsize>,
}

impl<S: Storage> Clone for AsyncStorage<S> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
            in_place: Arc::clone(&self.in_place),
        }
    }
}

fn failed(cause: impl std::fmt::Display) -> Error {
    Error::new(ErrorKind::Other, format!("storage task failed: {cause}"))
}

impl<S: Storage> AsyncStorage<S> {
    /// Wraps `storage`.
    pub fn new(storage: S) -> Self {
        Self {
            inner: Arc::new(storage),
            in_place: Arc::default(),
        }
    }

    /// The wrapped store, for blocking calls from blocking code.
    pub fn inner(&self) -> &Arc<S> {
        &self.inner
    }

    async fn run<T: Send + 'static>(
        &self,
        f: impl FnOnce(&S) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let inner = Arc::clone(&self.inner);
        tokio::task::spawn_blocking(move || f(&inner))
            .await
            .unwrap_or_else(|e| Err(failed(e)))
    }

    /// Runs a call in place when it is `small` and few others are, else like [`Self::run`].
    async fn run_small<T: Send + 'static>(
        &self,
        small: bool,
        f: impl FnOnce(&S) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        if small {
            // A call in place never waits, so a long loop of them has to give way itself.
            tokio::task::consume_budget().await;
            if let Some(_call) = InPlace::enter(&self.in_place) {
                // A panic becomes an error here too, as on the pool.
                return catch_unwind(AssertUnwindSafe(|| f(&self.inner)))
                    .unwrap_or_else(|_| Err(failed("panic")));
            }
        }
        self.run(f).await
    }

    /// [`Storage::get`].
    pub async fn get(&self, key: Vec<u8>) -> Result<Option<Vec<u8>>> {
        if let Some(hit) = staged_get(&key) {
            return Ok(hit);
        }
        self.run_small(true, move |s| s.get(&key)).await
    }

    /// [`Storage::multi_get`].
    pub async fn multi_get(&self, keys: Vec<Vec<u8>>) -> Result<Vec<Option<Vec<u8>>>> {
        let hits: Vec<Option<Option<Vec<u8>>>> = keys.iter().map(|k| staged_get(k)).collect();
        let mut values = self
            .run_small(keys.len() <= SMALL, move |s| {
                let refs: Vec<&[u8]> = keys.iter().map(Vec::as_slice).collect();
                s.multi_get(&refs)
            })
            .await?;
        for (value, hit) in values.iter_mut().zip(hits) {
            if let Some(hit) = hit {
                *value = hit;
            }
        }
        Ok(values)
    }

    /// [`Storage::write`].
    pub async fn write(&self, batch: Batch, sync: bool) -> Result<()> {
        if staging() {
            STAGED.with(|s| {
                let mut s = s.borrow_mut();
                for op in batch.ops() {
                    match op {
                        BatchOp::Put(k, v) => s.insert(k.clone(), Some(v.clone())),
                        BatchOp::Delete(k) => s.insert(k.clone(), None),
                    };
                }
            });
            return Ok(());
        }
        let small = !sync && batch.len() <= SMALL && batch.byte_len() <= SMALL_BYTES;
        self.run_small(small, move |s| s.write(&batch, sync)).await
    }

    /// [`Storage::snapshot`].
    pub async fn snapshot(&self) -> Result<S::Snapshot> {
        self.run_small(true, |s| Ok(s.snapshot())).await
    }

    /// [`Storage::iter`].
    pub async fn iter(
        &self,
        range: KeyRange,
        direction: Direction,
        limit: Option<usize>,
        snapshot: Option<S::Snapshot>,
    ) -> Result<Vec<Entry>> {
        let staged: Vec<(Vec<u8>, Option<Vec<u8>>)> = STAGED
            .try_with(|s| {
                s.borrow()
                    .iter()
                    .filter(|(k, _)| range.contains(k))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            })
            .unwrap_or_default();
        let small = limit.is_some_and(|n| n <= SMALL);
        if staged.is_empty() {
            return self
                .run_small(small, move |s| {
                    s.iter(&range, direction, limit, snapshot.as_ref())
                })
                .await;
        }
        // Read enough from the store that the staged deletes cannot leave fewer than
        // `limit`; staged puts past the last stored entry fall off when truncating.
        let deletes = staged.iter().filter(|(_, v)| v.is_none()).count();
        let inner_limit = limit.map(|l| l + deletes);
        let stored = self
            .run(move |s| s.iter(&range, direction, inner_limit, snapshot.as_ref()))
            .await?;
        let complete = inner_limit.is_none_or(|l| stored.len() < l);
        let boundary = stored.last().map(|(k, _)| k.clone());
        let mut merged: BTreeMap<Vec<u8>, Vec<u8>> = stored.into_iter().collect();
        for (key, value) in staged {
            let inside = complete
                || boundary.as_ref().is_some_and(|b| match direction {
                    Direction::Forward => key <= *b,
                    Direction::Backward => key >= *b,
                });
            match value {
                Some(v) if inside => {
                    merged.insert(key, v);
                }
                Some(_) => {}
                None => {
                    merged.remove(&key);
                }
            }
        }
        let mut out: Vec<Entry> = merged.into_iter().collect();
        if direction == Direction::Backward {
            out.reverse();
        }
        if let Some(l) = limit {
            out.truncate(l);
        }
        Ok(out)
    }

    /// [`Storage::compact`].
    pub async fn compact(&self, range: KeyRange) -> Result<()> {
        self.run(move |s| s.compact(&range)).await
    }

    /// [`Storage::property`].
    pub async fn property(&self, name: String) -> Option<String> {
        self.run(move |s| Ok(s.property(&name)))
            .await
            .ok()
            .flatten()
    }
}

#[cfg(test)]
mod staged_tests {
    use super::*;
    use crate::MemStorage;

    fn put(store: &MemStorage, pairs: &[(&str, &str)]) {
        let mut b = Batch::new();
        for (k, v) in pairs {
            b.put(k.as_bytes().to_vec(), v.as_bytes().to_vec());
        }
        store.write(&b, false).unwrap();
    }
    fn keys(entries: &[Entry]) -> Vec<String> {
        entries
            .iter()
            .map(|(k, _)| String::from_utf8(k.clone()).unwrap())
            .collect()
    }

    /// Panics or waits on request.
    #[derive(Default)]
    struct Probe {
        store: MemStorage,
        gate: Arc<std::sync::Mutex<()>>,
    }
    impl Storage for Probe {
        type Snapshot = <MemStorage as Storage>::Snapshot;
        fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
            assert_ne!(key, b"panic");
            if key == b"slow" {
                drop(self.gate.lock());
            }
            self.store.get(key)
        }
        fn write(&self, batch: &Batch, sync: bool) -> Result<()> {
            self.store.write(batch, sync)
        }
        fn snapshot(&self) -> Self::Snapshot {
            self.store.snapshot()
        }
        fn compact(&self, range: &KeyRange) -> Result<()> {
            self.store.compact(range)
        }
        fn property(&self, name: &str) -> Option<String> {
            self.store.property(name)
        }
    }

    /// Slow calls take at most half of the runtime's threads; a panic is an error.
    #[test]
    // The held lock is the slow disk; the thread that holds it runs none of the calls.
    #[allow(clippy::await_holding_lock)]
    fn slow_calls_leave_threads_free() {
        let probe = Probe::default();
        let gate = probe.gate.clone();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(4)
            .enable_time()
            .build()
            .unwrap();
        let store = AsyncStorage::new(probe);
        runtime.block_on(async move {
            let held = gate.lock().unwrap();
            let mut slow = tokio::task::JoinSet::new();
            for _ in 0..16 {
                let store = store.clone();
                slow.spawn(async move { store.get(b"slow".to_vec()).await });
            }
            let quick = store.clone();
            let answered = tokio::time::timeout(
                std::time::Duration::from_secs(10),
                tokio::spawn(async move { quick.get(b"quick".to_vec()).await }),
            )
            .await;
            assert!(answered.expect("a free thread").unwrap().is_ok());
            assert!(store.in_place.load(Ordering::Relaxed) <= 2);
            drop(held);
            while let Some(done) = slow.join_next().await {
                done.unwrap().unwrap();
            }
            let failure = tokio::spawn(async move {
                let error = store.get(b"panic".to_vec()).await.unwrap_err();
                (error, store.in_place.load(Ordering::Relaxed))
            });
            let (error, active) = failure.await.unwrap();
            assert!(error.message().starts_with("storage task failed"));
            assert_eq!(active, 0);
        });
    }

    #[tokio::test]
    async fn staged_writes_are_seen_inside_and_written_by_nobody() {
        let mem = MemStorage::new();
        put(&mem, &[("a", "1"), ("b", "2"), ("c", "3"), ("d", "4")]);
        let store = AsyncStorage::new(mem);
        let (seen, batch) = staged(async {
            let mut b = Batch::new();
            b.put(b"bb".to_vec(), b"x".to_vec())
                .delete(b"c".to_vec())
                .put(b"a".to_vec(), b"9".to_vec());
            store.write(b, false).await.unwrap();
            let all = store
                .iter(KeyRange::all(), Direction::Forward, None, None)
                .await
                .unwrap();
            let first2 = store
                .iter(KeyRange::all(), Direction::Forward, Some(3), None)
                .await
                .unwrap();
            let last2 = store
                .iter(KeyRange::all(), Direction::Backward, Some(2), None)
                .await
                .unwrap();
            let a = store.get(b"a".to_vec()).await.unwrap();
            let c = store
                .multi_get(vec![b"c".to_vec(), b"d".to_vec()])
                .await
                .unwrap();
            (keys(&all), keys(&first2), keys(&last2), a, c)
        })
        .await;
        assert_eq!(seen.0, ["a", "b", "bb", "d"]);
        assert_eq!(seen.1, ["a", "b", "bb"]);
        assert_eq!(seen.2, ["d", "bb"]);
        assert_eq!(seen.3, Some(b"9".to_vec()));
        assert_eq!(seen.4, vec![None, Some(b"4".to_vec())]);
        // Nothing reached the store until the batch is written.
        assert_eq!(store.get(b"a".to_vec()).await.unwrap(), Some(b"1".to_vec()));
        assert_eq!(batch.len(), 3);
        store.write(batch, false).await.unwrap();
        let all = store
            .iter(KeyRange::all(), Direction::Forward, None, None)
            .await
            .unwrap();
        assert_eq!(keys(&all), ["a", "b", "bb", "d"]);
        assert!(!staging());
    }
}
