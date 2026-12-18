//! Runtime write policy and LevelDB tuning.
use crate::core::{Core, CoreError, CoreOptions, Result};
use ssdb_storage::{KeyRange, LevelStorage, Storage, leveldb::Options};
use std::path::Path;

impl<S: Storage> Core<S> {
    /// Change the client write gate. Background expiry remains active.
    pub fn set_read_only(&self, enabled: bool, reason: Option<&str>) {
        *self.read_only.write().unwrap() = enabled.then(|| {
            reason
                .filter(|s| !s.is_empty())
                .unwrap_or("the database is in read-only mode")
                .into()
        });
    }
    /// Current reason returned to clients.
    pub fn write_block_reason(&self) -> Option<String> {
        self.read_only.read().unwrap().clone()
    }
    pub(crate) fn assert_writable(&self) -> Result<()> {
        match self.write_block_reason() {
            Some(reason) => Err(CoreError::ReadOnly(reason)),
            None => Ok(()),
        }
    }
    /// Compact all LevelDB tables.
    pub async fn compact(&self) -> Result<()> {
        Ok(self.store.compact(KeyRange::all()).await?)
    }
}
impl Core<LevelStorage> {
    /// Open the engine with the requested native options, retaining the path for disk metrics.
    pub async fn open_level(path: &Path, mut core: CoreOptions, tuning: Options) -> Result<Self> {
        if tuning.block_cache_size == 0
            || tuning.write_buffer_size == 0
            || tuning.block_size == 0
            || tuning.max_open_files <= 0
            || tuning.max_file_size == 0
        {
            return Err(CoreError::Range(
                "LevelDB sizes and maxOpenFiles must be positive".into(),
            ));
        }
        if core.min_free_bytes > 9007199254740991 {
            return Err(CoreError::Range(
                "storage.minFreeBytes must be a non-negative integer".into(),
            ));
        }
        core.storage_path = Some(path.into());
        let path = path.to_path_buf();
        let db = tokio::task::spawn_blocking(move || LevelStorage::open(&path, &tuning))
            .await
            .map_err(crate::stats::error)??;
        Self::open(db, core).await
    }
}

#[tokio::test]
async fn modes_reopen() {
    use crate::value::Value;
    let path = std::env::temp_dir().join(format!(
        "ssdb-modes-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&path).unwrap();
    for (i, bits) in [0, 10, 0].into_iter().enumerate() {
        let db = Core::open_level(
            &path,
            CoreOptions {
                read_only: i == 2,
                sync: true,
                min_free_bytes: 9007199254740991,
                ..Default::default()
            },
            Options {
                bloom_bits_per_key: bits,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        if i > 0 {
            assert_eq!(db.get("key").await.unwrap(), Some(Value::Number(i as f64)));
        }
        assert!(
            db.health()
                .await
                .unwrap()
                .to_wire()
                .to_string()
                .contains("\"disk\":{\"ok\":false")
        );
        if i == 2 {
            assert!(matches!(
                db.incr("key", 1.).await,
                Err(CoreError::ReadOnly(_))
            ));
            assert!(db.check_integrity(true).await.is_err());
            db.set_read_only(false, None);
        }
        let mut session = db.session();
        session.multi();
        session
            .write(async { db.incr("key", 1.).await.map(Value::Number) })
            .await
            .unwrap();
        db.set_read_only(true, Some("maintenance"));
        assert_eq!(
            session.exec().await.unwrap_err().message(),
            "READONLY Write rejected: maintenance"
        );
        db.set_read_only(false, None);
        db.incr("key", 1.).await.unwrap();
        db.compact().await.unwrap();
        assert_eq!(db.get("absent").await.unwrap(), None);
    }
    LevelStorage::destroy(&path).unwrap();
}
