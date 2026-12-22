//! Compatibility with SSDiskDB 0.x: reads 0.5 data folders and backups, and runs the
//! differential tests.
//!
//! [`dump_folder`] prints every LevelDB record of a folder exactly like
//! `conformance/corpus/dump-corpus.cjs` (Node 0.5): `key-hex<TAB>value-hex`, one line per
//! record, sorted. Equal dumps prove the Rust engine reads a folder byte for byte, snappy
//! blocks included (the corpus gate, step 4.9).

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use ssdb_storage::leveldb::Options;
use ssdb_storage::{Direction, KeyRange, LevelStorage, Storage};

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// A failure while dumping a folder.
#[derive(Debug)]
pub struct DumpError(pub String);

impl std::fmt::Display for DumpError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for DumpError {}

/// Dumps every record of the LevelDB folder `folder` as `key-hex<TAB>value-hex\n` lines,
/// sorted by key bytes (lowercase hex; nothing at all for an empty database).
///
/// The folder is copied to a temporary folder first (without `LOCK`), and the copy is
/// opened: LevelDB writes on open (a new log, sometimes a compaction), and a corpus or a
/// user's data folder must never change because it was read.
pub fn dump_folder(folder: &Path) -> Result<String, DumpError> {
    if !folder.join("CURRENT").is_file() {
        return Err(DumpError(format!(
            "{} has no LevelDB CURRENT file",
            folder.display()
        )));
    }
    let tmp = TempCopy::of(folder)?;
    let options = Options {
        create_if_missing: false,
        ..Options::default()
    };
    let storage = LevelStorage::open(&tmp.0, &options).map_err(|e| DumpError(e.to_string()))?;
    let entries = storage
        .iter(&KeyRange::all(), Direction::Forward, None, None)
        .map_err(|e| DumpError(e.to_string()))?;
    drop(storage);
    let mut out = String::new();
    for (key, value) in &entries {
        hex(&mut out, key);
        out.push('\t');
        hex(&mut out, value);
        out.push('\n');
    }
    Ok(out)
}

/// The key of the `i`-th record written by [`write_rollback_keys`].
pub fn rollback_key(i: usize) -> String {
    format!("s:rollback:{i:04}")
}

/// The JSON string the `i`-th rollback record holds.
pub fn rollback_value(i: usize) -> String {
    format!("value-{i}")
}

/// Writes `count` string records into an existing 0.5 folder, in 0.5's on-disk format, in one
/// synced batch, then closes the folder: the Rust half of the rollback gate (step 4.10). Node
/// 0.5 must then read them, and every record that was already there must be unchanged.
///
/// Format of each record (`legacy/node-0.x/core/codec.ts`, `encodePayloadValue`): key `s:<name>`, value
/// `00` (no TTL) + `00` (JSON payload) + the JSON text, e.g. `"value-7"`.
pub fn write_rollback_keys(folder: &Path, count: usize) -> Result<(), DumpError> {
    let options = Options {
        create_if_missing: false,
        ..Options::default()
    };
    let storage = LevelStorage::open(folder, &options).map_err(|e| DumpError(e.to_string()))?;
    let mut batch = ssdb_storage::Batch::new();
    for i in 0..count {
        let mut value = vec![0u8, 0u8];
        value.extend_from_slice(format!("\"{}\"", rollback_value(i)).as_bytes());
        batch.put(rollback_key(i), value);
    }
    storage
        .write(&batch, true)
        .map_err(|e| DumpError(e.to_string()))?;
    Ok(())
}

fn hex(out: &mut String, bytes: &[u8]) {
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
}

/// A temporary copy of a folder's files, removed on drop.
struct TempCopy(PathBuf);

impl TempCopy {
    fn of(folder: &Path) -> Result<Self, DumpError> {
        use std::sync::atomic::{AtomicU32, Ordering};
        static N: AtomicU32 = AtomicU32::new(0);
        let n = N.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("ssdb-compat-dump-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let io = |e: std::io::Error| DumpError(format!("copying {}: {e}", folder.display()));
        std::fs::create_dir_all(&dir).map_err(io)?;
        let copy = TempCopy(dir);
        for entry in std::fs::read_dir(folder).map_err(io)? {
            let entry = entry.map_err(io)?;
            let name = entry.file_name();
            if name != "LOCK" && entry.file_type().map_err(io)?.is_file() {
                std::fs::copy(entry.path(), copy.0.join(&name)).map_err(io)?;
            }
        }
        Ok(copy)
    }
}

impl Drop for TempCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(VERSION, "1.0.0-dev");
    }

    fn corpus(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../conformance/corpus")
            .join(name)
    }

    /// The corpus gate: the Rust dump of each 0.5 corpus folder equals the dump Node 0.5
    /// wrote, byte for byte. v0.5-full holds snappy-compressed tables, every data prefix,
    /// keys above U+FFFF, binary values and legacy raw-JSON records.
    #[test]
    fn corpus_dumps_match_node() {
        for name in ["v0.5-basic", "v0.5-full"] {
            let want = std::fs::read_to_string(corpus(&format!("{name}.dump"))).unwrap();
            let got = dump_folder(&corpus(name)).unwrap();
            assert!(
                got == want,
                "{name}: the Rust dump differs from the Node 0.5 dump"
            );
            assert!(!got.is_empty());
        }
    }

    #[test]
    fn dumping_does_not_change_the_folder() {
        let folder = corpus("v0.5-basic");
        let listing = || {
            let mut files: Vec<(String, Vec<u8>)> = std::fs::read_dir(&folder)
                .unwrap()
                .map(|e| {
                    let p = e.unwrap().path();
                    (
                        p.file_name().unwrap().to_string_lossy().into_owned(),
                        std::fs::read(&p).unwrap(),
                    )
                })
                .collect();
            files.sort();
            files
        };
        let before = listing();
        dump_folder(&folder).unwrap();
        assert!(before == listing(), "dump_folder changed the corpus folder");
    }

    #[test]
    fn a_folder_without_a_database_is_refused() {
        let err = dump_folder(Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap_err();
        assert!(err.0.contains("CURRENT"), "{err}");
    }
    #[test]
    fn rollback_keys_use_the_0_5_record_format() {
        let src = corpus("v0.5-basic");
        let copy = TempCopy::of(&src).unwrap();
        write_rollback_keys(&copy.0, 3).unwrap();
        let dump = dump_folder(&copy.0).unwrap();
        // "s:rollback:0001" -> 00 00 "value-1"
        let mut want = String::new();
        hex(&mut want, b"s:rollback:0001");
        want.push('\t');
        hex(&mut want, b"\x00\x00\"value-1\"");
        assert!(dump.lines().any(|l| l == want), "{want} not in dump");
        assert_eq!(dump.lines().count(), 146 + 3);
        // A missing folder is not created.
        assert!(write_rollback_keys(&copy.0.join("nope"), 1).is_err());
    }
}
