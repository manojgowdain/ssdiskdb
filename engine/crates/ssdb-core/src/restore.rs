//! Validate before entering maintenance, then restore primary bytes and regenerate derived rows.
use crate::{
    backup::{Records, Secret, read_backup},
    codec::{decode_record, encode_record},
    core::{Core, Result, zset_companion_keys},
    keys,
    stats::error,
};
use ssdb_storage::{Batch, Storage};
use std::{collections::BTreeMap, path::Path};
/// Handling of existing data.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Clear data while preserving configuration.
    Replace,
    /// Overwrite only the supplied keys.
    Merge,
}
/// Counts for restore and JSON Lines import.
#[derive(Debug)]
pub struct Restored {
    /// Live input rows.
    pub restored: usize,
    /// Rows already expired at restore time.
    pub skipped_expired: usize,
}
fn derived(batch: &mut Batch, key: &str, raw: &[u8], insert: bool) {
    let r = decode_record(raw);
    if let Some(at) = r.expires_at {
        let index = keys::ttl_index_key(at as i64, key);
        if insert {
            batch.put(index, vec![]);
        } else {
            batch.delete(index);
        }
    }
    for index in zset_companion_keys(key, r.payload) {
        if insert {
            batch.put(index, encode_record(&[], r.expires_at));
        } else {
            batch.delete(index);
        }
    }
}
impl<S: Storage> Core<S> {
    /// Restore a fully verified backup in batches of at most 1,000 records.
    pub async fn restore(&self, path: &Path, key: Option<Secret>, mode: Mode) -> Result<Restored> {
        let path = path.to_owned();
        let records = tokio::task::spawn_blocking(move || read_backup(&path, key.as_ref()))
            .await
            .map_err(error)??;
        self.apply_records(records, mode).await
    }
    pub(crate) async fn apply_records(&self, records: Records, mode: Mode) -> Result<Restored> {
        self.assert_writable()?;
        let _exclusive = self.maintenance.write().await;
        self.assert_writable()?;
        if mode == Mode::Replace {
            self.clear_data().await?;
            self.cache_clear("");
        }
        let now = self.now();
        let mut restored = 0;
        for chunk in records.chunks(1000) {
            let mut unique = BTreeMap::new();
            for (key, raw) in chunk {
                if decode_record(raw).expires_at.is_some_and(|at| at <= now) {
                    continue;
                }
                restored += 1;
                unique.insert(key.as_str(), raw);
            }
            if unique.is_empty() {
                continue;
            }
            let keys: Vec<_> = unique.keys().copied().collect();
            let _guard = self.locks.lock_many(&keys).await;
            let old = self
                .store
                .multi_get(keys.iter().map(|k| k.as_bytes().to_vec()).collect())
                .await?;
            let mut b = Batch::new();
            for ((k, raw), previous) in unique.into_iter().zip(old) {
                if let Some(v) = previous {
                    derived(&mut b, k, &v, false);
                }
                b.put(k, raw.clone());
                derived(&mut b, k, raw, true);
            }
            self.commit_batch(b).await?;
            self.metrics.lock().unwrap().writes += keys.len() as u64;
        }
        Ok(Restored {
            restored,
            skipped_expired: records.len() - restored,
        })
    }
}

#[tokio::test]
async fn restore_corpus() {
    use ssdb_storage::{Direction, KeyRange, MemStorage};
    let corpus = Path::new("../../../conformance/corpus");
    let dump = std::fs::read_to_string(corpus.join("v0.5-full.dump")).unwrap();
    let db = Core::open(MemStorage::new(), Default::default())
        .await
        .unwrap();
    let hex = |v: &[u8]| v.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let mut markers = Batch::new();
    for line in dump.lines().take(2) {
        let (k, v) = line.split_once('\t').unwrap();
        let decode = |s: &str| {
            (0..s.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
                .collect::<Vec<_>>()
        };
        markers.put(decode(k), decode(v));
    }
    db.store.write(markers, false).await.unwrap();
    for kind in ["plain", "gzip", "encrypted"] {
        db.incr("remove", 1.).await.unwrap();
        let key = (kind == "encrypted").then(|| {
            Secret::Passphrase(zeroize::Zeroizing::new(
                "ssdiskdb-corpus-passphrase-v1".into(),
            ))
        });
        let path = corpus.join(format!("backups/v0.5-full.{kind}.ssdbak"));
        db.restore(&path, key, Mode::Replace).await.unwrap();
        let rows = db
            .store
            .iter(KeyRange::all(), Direction::Forward, None, None)
            .await
            .unwrap();
        let actual: Vec<_> = rows
            .iter()
            .map(|(k, v)| format!("{}\t{}", hex(k), hex(v)))
            .collect();
        // Node 0.5 also omits the six superseded rate-limit TTL rows.
        let omitted: Vec<String> =
            serde_json::from_str(include_str!("../tests/golden/restore-omitted.json")).unwrap();
        assert_eq!(omitted.len(), 6);
        let expected: Vec<_> = dump
            .lines()
            .filter(|line| !omitted.iter().any(|s| s == line))
            .collect();
        assert_eq!(expected.len() + 6, dump.lines().count());
        assert_eq!(actual.len(), expected.len());
        for (a, b) in actual.iter().zip(expected) {
            assert_eq!(a, b);
        }
    }
    let expired = encode_record(&[0, 49], Some(1));
    let result = db
        .apply_records(vec![("s:expired".into(), expired)], Mode::Merge)
        .await
        .unwrap();
    assert_eq!(result.skipped_expired, 1);
    db.incr("safe", 1.).await.unwrap();
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), b"damaged").unwrap();
    assert!(db.restore(file.path(), None, Mode::Replace).await.is_err());
    assert!(db.exists("safe").await.unwrap());
}
