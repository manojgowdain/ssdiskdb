//! Refuse legacy folders. A missing SQLite file is normal for a new Rust store.
use crate::{
    core::{Core, FIELD_KEYS_MARKER, Result, ZSET_INDEX_MARKER},
    stats::error,
};
use rusqlite::{Connection, OpenFlags};
use ssdb_storage::Storage;
use std::path::Path;
const OLD: &str = "Unsupported SSDiskDB folder: open it once with SSDiskDB 0.5 before using 1.0";
fn check_sqlite(folder: &Path) -> Result<()> {
    let file = folder.join("ssdiskdb-config.sqlite");
    if !file.try_exists().map_err(error)? {
        return Ok(());
    }
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(error)?;
    let meta: bool = db
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !meta {
        return Err(error(OLD));
    }
    let count:u32=db.query_row("SELECT count(DISTINCT key) FROM meta WHERE key IN ('legacy_leveldb_config_imported','namespace_prefix_v2','field_keys_v2') AND length(value)>0",[],|r|r.get(0)).map_err(error)?;
    if count != 3 {
        return Err(error(OLD));
    }
    Ok(())
}
impl<S: Storage> Core<S> {
    pub(crate) async fn check_format(&self, nonempty: bool) -> Result<()> {
        if nonempty {
            let marks = self
                .store
                .multi_get(vec![
                    FIELD_KEYS_MARKER.as_bytes().to_vec(),
                    ZSET_INDEX_MARKER.as_bytes().to_vec(),
                ])
                .await?;
            if marks.iter().any(Option::is_none) {
                return Err(error(OLD));
            }
        }
        if let Some(dir) = self.storage_path.clone() {
            tokio::task::spawn_blocking(move || check_sqlite(&dir))
                .await
                .map_err(error)??;
        }
        Ok(())
    }
}
#[tokio::test]
async fn format_gate() {
    use ssdb_storage::{Batch, LevelStorage, MemStorage};
    for key in ["s:old", FIELD_KEYS_MARKER, ZSET_INDEX_MARKER] {
        let s = MemStorage::new();
        let mut b = Batch::new();
        b.put(key, vec![1]);
        s.write(&b, false).unwrap();
        assert_eq!(
            Core::open(s, Default::default())
                .await
                .unwrap_err()
                .message(),
            OLD
        );
    }
    let dir = std::env::temp_dir().join(format!(
        "ssdb-format-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    std::fs::create_dir(&dir).unwrap();
    for entry in std::fs::read_dir("../../../conformance/corpus/v0.5-full").unwrap() {
        let entry = entry.unwrap();
        std::fs::copy(entry.path(), dir.join(entry.file_name())).unwrap();
    }
    drop(
        Core::open_level(&dir, Default::default(), Default::default())
            .await
            .unwrap(),
    );
    let file = dir.join("ssdiskdb-config.sqlite");
    let db = Connection::open(&file).unwrap();
    db.execute("DELETE FROM meta WHERE key='namespace_prefix_v2'", [])
        .unwrap();
    drop(db);
    assert_eq!(check_sqlite(&dir).unwrap_err().message(), OLD);
    LevelStorage::destroy(&dir).unwrap();
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir_all(&dir).unwrap();
}
