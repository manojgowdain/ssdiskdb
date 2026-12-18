//! [`Storage`] on a LevelDB folder.

use std::path::Path;
use std::sync::Arc;

use crate::leveldb::{Db, Options, Snapshot, WriteBatch};
use crate::{Batch, BatchOp, Direction, Entry, KeyRange, Result, Storage, StorageSnapshot};

/// A LevelDB folder, opened by this process. Cheap to share: clone the `Arc` it lives in,
/// or wrap it in [`crate::AsyncStorage`].
#[derive(Debug)]
pub struct LevelStorage {
    path: std::path::PathBuf,
    db: Arc<Db>,
}

impl LevelStorage {
    /// Opens (or creates, per `options`) the LevelDB folder at `path`.
    pub fn open(path: &Path, options: &Options) -> Result<Self> {
        Ok(Self {
            path: path.into(),
            db: Db::open(path, options)?,
        })
    }

    /// Repairs a folder that no longer opens. The folder must not be open (see [`Db::repair`]).
    pub fn repair(path: &Path) -> Result<()> {
        Ok(Db::repair(path)?)
    }

    /// Deletes the database in `path`. The folder must not be open.
    pub fn destroy(path: &Path) -> Result<()> {
        Ok(Db::destroy(path)?)
    }

    /// The LevelDB handle.
    pub fn db(&self) -> &Arc<Db> {
        &self.db
    }
}

/// A [`LevelStorage`] snapshot. Clones share one LevelDB snapshot.
#[derive(Debug, Clone)]
pub struct LevelSnapshot(Arc<Snapshot>);

impl StorageSnapshot for LevelSnapshot {
    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        Ok(self.0.get(key)?)
    }

    fn scan(
        &self,
        range: &KeyRange,
        direction: Direction,
        limit: Option<usize>,
    ) -> Result<Vec<Entry>> {
        let (start, end) = range.half_open();
        let mut it = self.0.iter(start.as_deref(), end.as_deref());
        let limit = limit.unwrap_or(usize::MAX);
        let mut out = Vec::new();
        match direction {
            Direction::Forward => it.seek_to_first(),
            Direction::Backward => it.seek_to_last(),
        }
        while out.len() < limit && it.valid() {
            out.push((it.key().to_vec(), it.value().to_vec()));
            match direction {
                Direction::Forward => it.next(),
                Direction::Backward => it.prev(),
            }
        }
        it.status()?;
        Ok(out)
    }
}

impl Storage for LevelStorage {
    fn directory(&self) -> Option<&Path> {
        Some(&self.path)
    }
    type Snapshot = LevelSnapshot;

    fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        Ok(self.db.get(key)?)
    }

    fn write(&self, batch: &Batch, sync: bool) -> Result<()> {
        let mut wb = WriteBatch::new();
        for op in batch.ops() {
            match op {
                BatchOp::Put(k, v) => wb.put(k, v),
                BatchOp::Delete(k) => wb.delete(k),
            };
        }
        Ok(self.db.write(&wb, sync)?)
    }

    fn snapshot(&self) -> LevelSnapshot {
        LevelSnapshot(Arc::new(self.db.snapshot()))
    }

    fn compact(&self, range: &KeyRange) -> Result<()> {
        // LevelDB compacts an inclusive range; covering a little more is harmless.
        let (start, end) = range.half_open();
        self.db.compact_range(start.as_deref(), end.as_deref());
        Ok(())
    }

    fn property(&self, name: &str) -> Option<String> {
        self.db.property(name)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::leveldb::tests::TempDir;

    #[test]
    fn storage_suite_on_leveldb() {
        crate::suite::run_all(|| {
            let dir = TempDir::new("suite");
            let storage = LevelStorage::open(&dir.0, &Options::default()).unwrap();
            (storage, dir)
        });
    }

    #[test]
    fn errors_keep_their_kind() {
        let dir = TempDir::new("kinds");
        let _held = LevelStorage::open(&dir.0, &Options::default()).unwrap();
        let err = LevelStorage::open(&dir.0, &Options::default()).unwrap_err();
        assert_eq!(err.kind(), crate::ErrorKind::LockConflict);
        let missing = TempDir::new("kinds-missing");
        let options = Options {
            create_if_missing: false,
            ..Options::default()
        };
        assert_eq!(
            LevelStorage::open(&missing.0, &options).unwrap_err().kind(),
            crate::ErrorKind::NotFound
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn async_storage_on_leveldb() {
        let dir = TempDir::new("async");
        let storage = LevelStorage::open(&dir.0, &Options::default()).unwrap();
        crate::suite::run_async(storage).await;
    }
}
