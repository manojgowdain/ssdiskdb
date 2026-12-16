//! [`Storage`] in memory, for unit tests of the layers above (no folder, no LevelDB).

use std::collections::BTreeMap;
use std::ops::Bound;
use std::sync::{Arc, RwLock};

use crate::{Batch, BatchOp, Direction, Entry, KeyRange, Result, Storage, StorageSnapshot};

type Map = BTreeMap<Vec<u8>, Vec<u8>>;

/// An in-memory store with the same behaviour as [`crate::LevelStorage`]: bytewise order,
/// atomic batches, consistent snapshots. Nothing is persisted; `sync` is ignored.
///
/// Snapshots share the map through an `Arc`; a write copies the map only while a snapshot
/// still holds the old one (copy on write), so a snapshot never changes.
#[derive(Debug, Default)]
pub struct MemStorage {
    map: RwLock<Arc<Map>>,
}

impl MemStorage {
    /// An empty store.
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of keys.
    pub fn len(&self) -> usize {
        self.current().len()
    }

    /// True when the store holds no key.
    pub fn is_empty(&self) -> bool {
        self.current().is_empty()
    }

    fn current(&self) -> Arc<Map> {
        Arc::clone(&self.map.read().unwrap_or_else(|e| e.into_inner()))
    }
}

/// A [`MemStorage`] snapshot: the map as it was.
#[derive(Debug, Clone)]
pub struct MemSnapshot(Arc<Map>);

impl StorageSnapshot for MemSnapshot {
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        Ok(self.0.get(key).cloned())
    }

    fn scan(
        &self,
        range: &KeyRange,
        direction: Direction,
        limit: Option<usize>,
    ) -> Result<Vec<Entry>> {
        // An empty or inverted range has nothing in it (BTreeMap::range would panic).
        let (start, end) = range.half_open();
        if let (Some(s), Some(e)) = (&start, &end) {
            if s >= e {
                return Ok(Vec::new());
            }
        }
        let bounds = (
            start.map_or(Bound::Unbounded, Bound::Included),
            end.map_or(Bound::Unbounded, Bound::Excluded),
        );
        let items = self
            .0
            .range::<Vec<u8>, _>(bounds)
            .map(|(k, v)| (k.clone(), v.clone()));
        let limit = limit.unwrap_or(usize::MAX);
        Ok(match direction {
            Direction::Forward => items.take(limit).collect(),
            Direction::Backward => items.rev().take(limit).collect(),
        })
    }
}

impl Storage for MemStorage {
    type Snapshot = MemSnapshot;

    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        Ok(self.current().get(key).cloned())
    }

    fn write(&self, batch: &Batch, _sync: bool) -> Result<()> {
        let mut guard = self.map.write().unwrap_or_else(|e| e.into_inner());
        // Copies the map only if a snapshot still shares it; readers never see half a batch
        // because the whole batch is applied under the write lock.
        let map = Arc::make_mut(&mut guard);
        for op in batch.ops() {
            match op {
                BatchOp::Put(k, v) => {
                    map.insert(k.clone(), v.clone());
                }
                BatchOp::Delete(k) => {
                    map.remove(k);
                }
            }
        }
        Ok(())
    }

    fn snapshot(&self) -> MemSnapshot {
        MemSnapshot(self.current())
    }

    fn compact(&self, _range: &KeyRange) -> Result<()> {
        Ok(())
    }

    fn property(&self, name: &str) -> Option<String> {
        (name == "mem.keys").then(|| self.len().to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_suite_on_memory() {
        crate::suite::run_all(|| (MemStorage::new(), ()));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn async_storage_on_memory() {
        crate::suite::run_async(MemStorage::new()).await;
    }

    #[test]
    fn snapshots_survive_copy_on_write() {
        let s = MemStorage::new();
        s.write(Batch::new().put("k", "1"), false).unwrap();
        let a = s.snapshot();
        s.write(Batch::new().put("k", "2"), false).unwrap();
        let b = s.snapshot();
        s.write(Batch::new().delete("k"), false).unwrap();
        assert_eq!(a.get(b"k").unwrap().as_deref(), Some(&b"1"[..]));
        assert_eq!(b.get(b"k").unwrap().as_deref(), Some(&b"2"[..]));
        assert_eq!(s.get(b"k").unwrap(), None);
        assert!(s.is_empty());
        assert_eq!(s.property("mem.keys").as_deref(), Some("0"));
    }
}
