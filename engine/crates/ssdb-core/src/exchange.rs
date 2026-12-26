//! Portable JSON Lines export and import in Node wire format.
use crate::{
    backup::{Records, atomic_file, live},
    codec::{decode_record, encode_record},
    core::{Core, Result, is_safe_integer},
    js_json::{self, JsObject, JsValue as J},
    keys,
    restore::{Mode, Restored},
    stats::error,
    value::{Value, decode_payload, encode_payload},
};
use ssdb_storage::Storage;
use std::{
    fs::File,
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
};

fn decode(line: &str, index: usize) -> Result<(String, Vec<u8>)> {
    let bad = |msg: &str| error(format!("Line {index}: {msg}"));
    let J::Object(o) =
        js_json::parse(line).map_err(|_| error(format!("Line {index} is not valid JSON")))?
    else {
        return Err(error(format!("Line {index} must be a JSON object")));
    };
    let string = |k: &str| match o.get(k) {
        Some(J::String(v)) => Some(v.as_str()),
        _ => None,
    };
    let kind = keys::DATA_PREFIXES
        .into_iter()
        .chain(keys::SIDE_RECORD_PREFIXES)
        .find(|k| keys::record_type_name(k) == string("type"))
        .ok_or_else(|| bad("unknown type"))?;
    let key = string("key").ok_or_else(|| bad("key must be a string"))?;
    let field = string("field");
    if matches!(kind, "z" | "h") != field.is_some() {
        return Err(bad(if field.is_none() {
            "hash and zset lines need a string field"
        } else {
            "only hash and zset lines have a field"
        }));
    }
    let value = Value::from_wire(
        o.get("value")
            .ok_or_else(|| bad("value is missing"))?
            .clone(),
    );
    if kind == "z" && !matches!(value,Value::Number(n) if n.is_finite()) {
        return Err(bad("a zset value must be a finite score"));
    }
    let side = keys::SIDE_RECORD_PREFIXES.contains(&kind);
    if side
        && !matches!(
            (kind, &value),
            ("xg", Value::Object(_)) | ("q" | "lk" | "le", Value::String(_))
        )
    {
        return Err(bad("the value does not fit its type"));
    }
    let at = match o.get("expiresAt") {
        None => None,
        Some(J::Number(v)) if is_safe_integer(*v) && *v >= 0. => Some(*v as u64),
        _ => return Err(bad("expiresAt must be a millisecond timestamp")),
    };
    Ok((
        if side {
            format!("{kind}:{}", keys::escape_key_name(key))
        } else {
            keys::storage_key(kind, key, field)
        },
        encode_record(&encode_payload(&value), at),
    ))
}
impl<S: Storage> Core<S> {
    /// Write every live logical record from a single consistent snapshot.
    pub async fn export_data(&self, path: &Path) -> Result<u64> {
        let path = path.to_owned();
        let now = self.now();
        let snapshot = self.store.snapshot().await?;
        tokio::task::spawn_blocking(move || {
            atomic_file(&path, |file| {
                let mut out = BufWriter::new(file);
                let count = live(&snapshot, now, |key, raw| {
                    let p = keys::parse_record_key(key).expect("live primary");
                    let mut o = JsObject::new();
                    o.insert(
                        "type",
                        J::String(keys::record_type_name(&p.kind).unwrap().into()),
                    );
                    o.insert("key", J::String(p.name));
                    if let Some(field) = p.field {
                        o.insert("field", J::String(field));
                    }
                    let r = decode_record(raw);
                    o.insert("value", decode_payload(r.payload)?.to_wire());
                    if let Some(at) = r.expires_at {
                        o.insert("expiresAt", J::Number(at as f64));
                    }
                    writeln!(out, "{}", js_json::stringify(&J::Object(o))).map_err(error)
                })?;
                out.flush().map_err(error)?;
                Ok(count)
            })
        })
        .await
        .map_err(error)?
    }
    /// Validate the whole input before either merging or replacing.
    pub async fn import_data(&self, path: &Path, mode: Mode) -> Result<Restored> {
        let path = path.to_owned();
        let records = tokio::task::spawn_blocking(move || {
            BufReader::new(File::open(path).map_err(error)?)
                .lines()
                .enumerate()
                .filter(|(_, l)| !matches!(l,Ok(s) if s.is_empty()))
                .map(|(i, line)| decode(&line.map_err(error)?, i + 1))
                .collect::<Result<Records>>()
        })
        .await
        .map_err(error)??;
        self.apply_records(records, mode).await
    }
}

/// Backup, restore, export, import and the integrity check cover queues, consumer groups,
/// locks and elections, not only plain keys.
#[tokio::test]
async fn side_records_survive_backup_and_export() {
    use crate::{coord::LockMode, queue::AddOptions};
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    let p = "client:app:";
    let (queue, events, lock) = (
        format!("{p}mail:q%"),
        format!("{p}events"),
        format!("{p}lock"),
    );
    let add = AddOptions::default();
    for text in ["first", "é😀"] {
        db.queue_add(&queue, &Value::String(text.into()), &add)
            .await
            .unwrap();
    }
    db.incr("plain", 1.).await.unwrap();
    db.xgroup_create(&events, "g", "$", true).await.unwrap();
    let lease = db
        .lock_acquire(&lock, "me", 600_000, 1, LockMode::Write)
        .await
        .unwrap();
    assert!(lease.0.is_some());
    db.leader_elect("workers", "me", 600_000).await.unwrap();
    let rows = async || {
        let all = ssdb_storage::KeyRange::all();
        db.store
            .iter(all, ssdb_storage::Direction::Forward, None, None)
            .await
            .unwrap()
    };
    let before = rows().await;
    for prefix in ["q:", "xg:", "lk:", "le:", "s:"] {
        assert!(before.iter().any(|(k, _)| k.starts_with(prefix.as_bytes())));
    }

    let dir = tempfile::tempdir().unwrap();
    let (backup, export) = (dir.path().join("a.ssdbak"), dir.path().join("a.jsonl"));
    assert_eq!(db.backup(&backup, true).await.unwrap().records, 5);
    assert_eq!(crate::backup::verify_backup(&backup, None).unwrap(), 5);
    assert_eq!(db.export_data(&export).await.unwrap(), 5);
    let Value::Object(report) = db.check_integrity(false).await.unwrap() else {
        panic!()
    };
    assert!(report.contains(&("unknownKeys".into(), Value::Number(0.))));
    assert!(report.contains(&("records".into(), Value::Number(5.))));

    for from_backup in [true, false] {
        db.queue_add(&queue, &Value::Null, &add).await.unwrap();
        db.queue_add("later", &Value::Null, &add).await.unwrap();
        db.lock_release(&lock, "me").await.unwrap();
        if from_backup {
            db.restore(&backup, None, Mode::Replace).await.unwrap();
        } else {
            db.import_data(&export, Mode::Replace).await.unwrap();
        }
        assert_eq!(rows().await, before);
        assert_eq!(db.queue_counts(&queue).await.unwrap().waiting, 2);
    }
    std::fs::write(&export, "{\"type\":\"queue\",\"key\":\"q\",\"value\":1}\n").unwrap();
    assert!(db.import_data(&export, Mode::Merge).await.is_err());
}

#[tokio::test]
async fn exchange_node() {
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    let input = Path::new("../../../conformance/corpus/backups/v0.5-full.jsonl");
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("rust.jsonl");
    db.incr("old", 1.).await.unwrap();
    db.import_data(input, Mode::Replace).await.unwrap();
    assert!(!db.exists("old").await.unwrap());
    db.export_data(&output).await.unwrap();
    let expected = std::fs::read_to_string(input)
        .unwrap()
        .replace("\r\n", "\n");
    assert_eq!(std::fs::read_to_string(&output).unwrap(), expected);
    if let Ok(node) = std::env::var("SSDB_TEST_NODE20") {
        let returned = dir.path().join("node.jsonl");
        assert!(std::process::Command::new(node).args(["-e",r#"const {connect}=require('../../../legacy/node-0.x/dist/cjs/core/index.js');(async()=>{const db=await connect(process.argv[1]);try{await db.importData(process.argv[2],{mode:'replace'});await db.exportData(process.argv[3])}finally{await db.close()}})()"#]).arg(dir.path().join("db")).arg(&output).arg(&returned).status().unwrap().success());
        assert_eq!(std::fs::read_to_string(returned).unwrap(), expected);
    }
    std::fs::write(&output, "{}\n").unwrap();
    assert!(db.import_data(&output, Mode::Replace).await.is_err());
    assert!(db.dbsize().await.unwrap() > 0);
}
