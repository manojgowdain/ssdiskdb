//! Audit derived rows against a snapshot. Recheck under the primary key lock before repair.
use crate::{
    codec::{decode_record, encode_record},
    core::{Core, Result, zset_companion_keys},
    keys,
    value::Value,
};
use ssdb_storage::{Batch, Direction, KeyRange, Storage, StorageSnapshot};

#[derive(Default)]
struct Report {
    scanned: u64,
    records: u64,
    types: Vec<(String, Value)>,
    expired: u64,
    corrupt: Vec<Value>,
    bad: u64,
    stale: u64,
    missing_ttl: u64,
    orphan: u64,
    missing_index: u64,
    unknown: u64,
    repaired: u64,
    structural: u64,
}
struct Link {
    primary: String,
    index: String,
    ttl: Option<u64>,
    from_primary: bool,
}
impl Link {
    fn expected(&self, raw: Option<&[u8]>) -> Option<Vec<u8>> {
        let record = decode_record(raw?);
        if let Some(at) = self.ttl {
            return (record.expires_at == Some(at)).then(Vec::new);
        }
        zset_companion_keys(&self.primary, record.payload)
            .contains(&self.index)
            .then(|| encode_record(&[], record.expires_at))
    }
    fn target(&self) -> &str {
        if self.from_primary {
            &self.index
        } else {
            &self.primary
        }
    }
}
impl Report {
    fn visit(&mut self, key: &str, raw: &[u8], now: u64, links: &mut Vec<Link>) {
        self.scanned += 1;
        if key.starts_with("config:") {
            return;
        }
        if let Some(rest) = key.strip_prefix("ttl/") {
            if let Some((at, primary)) = rest.split_once('/').and_then(|(s, p)| {
                s.parse::<u64>()
                    .ok()
                    .filter(|v| *v <= 9007199254740991)
                    .map(|v| (v, p))
            }) {
                links.push(Link {
                    primary: primary.into(),
                    index: key.into(),
                    ttl: Some(at),
                    from_primary: false,
                });
            } else {
                self.unknown += 1;
            }
            return;
        }
        if key.starts_with("zs:") {
            if let Some(p) = keys::parse_any_zset_index_key(key) {
                links.push(Link {
                    primary: keys::storage_key("z", &p.name, Some(&p.member)),
                    index: key.into(),
                    ttl: None,
                    from_primary: false,
                });
            } else {
                self.unknown += 1;
            }
            return;
        }
        let Some(p) = keys::parse_record_key(key) else {
            self.unknown += 1;
            return;
        };
        let r = decode_record(raw);
        if (raw.first() == Some(&1) && raw.len() < 9)
            || (r.version == 1 && r.payload.first().is_some_and(|v| *v > 2))
        {
            self.bad += 1;
            if self.corrupt.len() < 20 {
                self.corrupt
                    .push(Value::String(keys::readable_storage_key(key)));
            }
            return;
        }
        self.records += 1;
        let kind = keys::record_type_name(&p.kind).unwrap_or("unknown");
        if let Some((_, Value::Number(n))) = self.types.iter_mut().find(|(k, _)| k == kind) {
            *n += 1.;
        } else {
            self.types.push((kind.into(), Value::Number(1.)));
        }
        if let Some(at) = r.expires_at {
            self.expired += u64::from(at <= now);
            links.push(Link {
                primary: key.into(),
                index: keys::ttl_index_key(at as i64, key),
                ttl: Some(at),
                from_primary: true,
            });
        }
        for index in zset_companion_keys(key, r.payload) {
            links.push(Link {
                primary: key.into(),
                index,
                ttl: None,
                from_primary: true,
            });
        }
    }
    fn value(self, error: Option<String>) -> Value {
        let ok = error.is_none()
            && self.bad == 0
            && self.structural == self.missing_ttl + self.orphan + self.missing_index;
        let mut fields = vec![
            ("ok".into(), Value::Bool(ok)),
            ("scannedKeys".into(), Value::Number(self.scanned as f64)),
            ("records".into(), Value::Number(self.records as f64)),
            ("recordsByType".into(), Value::Object(self.types)),
            ("expiredPending".into(), Value::Number(self.expired as f64)),
            ("corrupt".into(), Value::Array(self.corrupt)),
        ];
        for (key, v) in [
            ("corruptCount", self.bad),
            ("staleTtlRows", self.stale),
            ("missingTtlRows", self.missing_ttl),
            ("orphanIndexRows", self.orphan),
            ("missingIndexRows", self.missing_index),
            ("unknownKeys", self.unknown),
            ("repaired", self.repaired),
        ] {
            fields.push((key.into(), Value::Number(v as f64)));
        }
        if let Some(e) = error {
            fields.push(("engineError".into(), Value::String(e)));
        }
        Value::Object(fields)
    }
}
impl<S: Storage> Core<S> {
    /// Inspect all primary records. Repair only expiry and score indexes.
    #[ssdb_macros::operation(("checkIntegrity",true))]
    pub async fn check_integrity(&self, repair: bool) -> Result<Value> {
        if repair {
            self.assert_writable()?;
        }
        let mut report = Report::default();
        let error = self
            .audit(repair, &mut report)
            .await
            .err()
            .map(|e| e.to_string());
        Ok(report.value(error))
    }
    async fn audit(&self, repair: bool, r: &mut Report) -> Result<()> {
        let now = self.now();
        let snapshot = self.store.snapshot().await?;
        let mut range = KeyRange::all();
        loop {
            let rows = self
                .store
                .iter(
                    range.clone(),
                    Direction::Forward,
                    Some(500),
                    Some(snapshot.clone()),
                )
                .await?;
            let Some((last, _)) = rows.last() else { break };
            range.start = std::ops::Bound::Excluded(last.clone());
            let mut links = vec![];
            for (k, v) in rows {
                r.visit(&String::from_utf8_lossy(&k), &v, now, &mut links);
            }
            if links.is_empty() {
                continue;
            }
            let view = snapshot.clone();
            let (links, values) = tokio::task::spawn_blocking(move || {
                let values = view.multi_get(
                    &links
                        .iter()
                        .map(|l| l.target().as_bytes())
                        .collect::<Vec<_>>(),
                );
                (links, values)
            })
            .await
            .map_err(crate::stats::error)?;
            for (link, v) in links.into_iter().zip(values?) {
                if if link.from_primary {
                    v.is_some()
                } else {
                    link.expected(v.as_deref()).is_some()
                } {
                    continue;
                }
                match (link.from_primary, link.ttl.is_some()) {
                    (true, true) => r.missing_ttl += 1,
                    (true, false) => r.missing_index += 1,
                    (false, true) => r.stale += 1,
                    (false, false) => r.orphan += 1,
                }
                if !repair {
                    continue;
                }
                let _guard = self.locks.lock(link.primary.as_bytes()).await;
                let raw = self.store.get(link.primary.as_bytes().to_vec()).await?;
                let desired = link.expected(raw.as_deref());
                if desired.is_some() != link.from_primary {
                    continue;
                }
                let mut batch = Batch::new();
                if let Some(value) = desired {
                    batch.put(link.index, value);
                } else {
                    batch.delete(link.index);
                }
                self.commit_batch(batch).await?;
                r.repaired += 1;
                if link.from_primary || link.ttl.is_none() {
                    r.structural += 1;
                }
            }
        }
        Ok(())
    }
}
#[tokio::test]
async fn integrity_rebuilds_indexes() {
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    let at = db.now() + 60000;
    let primary = keys::storage_key("z", "z", Some("m"));
    let raw = encode_record(&crate::value::encode_payload(&Value::Number(3.)), Some(at));
    let mut b = Batch::new();
    b.put(primary.clone(), raw.clone())
        .put(keys::ttl_index_key(1, &primary), vec![])
        .put(keys::zset_index_key("z", 2., "m"), vec![]);
    db.storage().write(b, false).await.unwrap();
    let check = |value: Value, key: &str, want: Value| {
        let Value::Object(fields) = value else {
            panic!()
        };
        assert!(fields.contains(&(key.into(), want)), "{fields:?}");
    };
    check(
        db.check_integrity(false).await.unwrap(),
        "ok",
        Value::Bool(false),
    );
    check(
        db.check_integrity(true).await.unwrap(),
        "repaired",
        Value::Number(4.),
    );
    check(
        db.check_integrity(false).await.unwrap(),
        "ok",
        Value::Bool(true),
    );
    assert_eq!(db.store.get(primary.into_bytes()).await.unwrap(), Some(raw));
    let mut b = Batch::new();
    b.put("s:bad", vec![1]);
    db.storage().write(b, false).await.unwrap();
    check(
        db.check_integrity(true).await.unwrap(),
        "corruptCount",
        Value::Number(1.),
    );
}
