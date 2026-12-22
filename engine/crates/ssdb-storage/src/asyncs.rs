//! Async access to any [`Storage`]: each call runs on tokio's blocking thread pool.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::Arc;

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

/// Wraps a [`Storage`] so async code can call it without blocking the reactor: every method
/// moves its work to `tokio::task::spawn_blocking`. Cheap to clone.
#[derive(Debug)]
pub struct AsyncStorage<S: Storage> {
    inner: Arc<S>,
}

impl<S: Storage> Clone for AsyncStorage<S> {
    fn clone(&self) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
        }
    }
}

impl<S: Storage> AsyncStorage<S> {
    /// Wraps `storage`.
    pub fn new(storage: S) -> Self {
        Self {
            inner: Arc::new(storage),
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
            .unwrap_or_else(|e| {
                Err(Error::new(
                    ErrorKind::Other,
                    format!("storage task failed: {e}"),
                ))
            })
    }

    /// [`Storage::get`].
    pub async fn get(&self, key: Vec<u8>) -> Result<Option<Vec<u8>>> {
        if let Some(hit) = staged_get(&key) {
            return Ok(hit);
        }
        self.run(move |s| s.get(&key)).await
    }

    /// [`Storage::multi_get`].
    pub async fn multi_get(&self, keys: Vec<Vec<u8>>) -> Result<Vec<Option<Vec<u8>>>> {
        let hits: Vec<Option<Option<Vec<u8>>>> = keys.iter().map(|k| staged_get(k)).collect();
        let mut values = self
            .run(move |s| {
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
        self.run(move |s| s.write(&batch, sync)).await
    }

    /// [`Storage::snapshot`] (cheap, but taken on the blocking pool like everything else).
    pub async fn snapshot(&self) -> Result<S::Snapshot> {
        self.run(|s| Ok(s.snapshot())).await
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
        if staged.is_empty() {
            return self
                .run(move |s| s.iter(&range, direction, limit, snapshot.as_ref()))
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
