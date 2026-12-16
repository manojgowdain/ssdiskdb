//! Async access to any [`Storage`]: each call runs on tokio's blocking thread pool.

use std::sync::Arc;

use crate::{Batch, Direction, Entry, Error, ErrorKind, KeyRange, Result, Storage};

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
        self.run(move |s| s.get(&key)).await
    }

    /// [`Storage::multi_get`].
    pub async fn multi_get(&self, keys: Vec<Vec<u8>>) -> Result<Vec<Option<Vec<u8>>>> {
        self.run(move |s| {
            let refs: Vec<&[u8]> = keys.iter().map(Vec::as_slice).collect();
            s.multi_get(&refs)
        })
        .await
    }

    /// [`Storage::write`].
    pub async fn write(&self, batch: Batch, sync: bool) -> Result<()> {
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
        self.run(move |s| s.iter(&range, direction, limit, snapshot.as_ref()))
            .await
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
