//! Multi-key operations on string keys, as 0.5 does them: `mget`, `mset`, `msetnx`,
//! `mdelete` and `batch`. Each takes the locks of all its keys (sorted, so two calls never
//! wait on each other in a cycle) and writes one atomic batch.
//!
//! **0.5 behaviour kept for parity:** bulk writes do not read the records they replace, so
//! an old TTL index row stays behind (the sweeper checks the record first and then removes
//! it); `mdelete` and `batch` count every distinct key they were given, present or not.

use ssdb_storage::{Batch, Storage};

use crate::codec::{decode_record, encode_record};
use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::scan::js_string;
use crate::value::{Value, decode_payload, encode_payload};

/// One entry of `mset` / `msetnx`: `[key, value]` or `{ key, value, ttl }`.
#[derive(Debug, Clone, PartialEq)]
pub struct MSetEntry {
    /// The key.
    pub key: String,
    /// The value.
    pub value: Value,
    /// TTL in ms.
    pub ttl: Option<f64>,
}

impl MSetEntry {
    /// The entries of a wire `entries` array. With `strict` (`msetnx`), a key that is not a
    /// string is a `TypeError`; otherwise (`mset`) it is made a string as JavaScript does.
    /// A TTL that can never be valid fails here, in entry order, as 0.5 checks it in the
    /// same loop as the keys.
    pub fn list_from_value(entries: &Value, strict: bool) -> Result<Vec<Self>> {
        let Value::Array(items) = entries else {
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(items.len());
        for item in items {
            let (key, value, ttl) = match item {
                Value::Array(a) => (a.first(), a.get(1), None),
                other => (
                    property(other, "key"),
                    property(other, "value"),
                    property(other, "ttl"),
                ),
            };
            let key = match key {
                Some(Value::String(k)) => k.clone(),
                _ if strict => return Err(CoreError::Type("MSET key must be a string".into())),
                Some(other) => js_string(other),
                None => "undefined".into(),
            };
            let ttl = ttl.map(ttl_number);
            if let Some(t) = ttl {
                check_ttl(t)?;
            }
            out.push(Self {
                key,
                value: value.cloned().unwrap_or(Value::Undefined),
                ttl,
            });
        }
        Ok(out)
    }
}

/// One operation of `batch`.
#[derive(Debug, Clone, PartialEq)]
pub enum WriteOp {
    /// Sets `key` to `value`, with an optional TTL in ms.
    Set {
        /// The key.
        key: String,
        /// The value.
        value: Value,
        /// TTL in ms.
        ttl: Option<f64>,
    },
    /// Deletes `key`.
    Delete {
        /// The key.
        key: String,
    },
}

impl WriteOp {
    /// The operations of a wire `operations` array, with 0.5's checks of `type` and `key`.
    pub fn list_from_value(operations: &Value) -> Result<Vec<Self>> {
        let Value::Array(items) = operations else {
            return Ok(Vec::new());
        };
        items
            .iter()
            .map(|op| {
                let kind = match property(op, "type") {
                    Some(Value::String(t)) if t == "set" || t == "delete" => t.as_str(),
                    _ => {
                        return Err(CoreError::Type(
                            "Batch operation type must be 'set' or 'delete'".into(),
                        ));
                    }
                };
                let Some(Value::String(key)) = property(op, "key") else {
                    return Err(CoreError::Type(
                        "Batch operation key must be a string".into(),
                    ));
                };
                Ok(if kind == "set" {
                    Self::Set {
                        key: key.clone(),
                        value: property(op, "value").cloned().unwrap_or(Value::Undefined),
                        ttl: property(op, "ttl").map(ttl_number),
                    }
                } else {
                    Self::Delete { key: key.clone() }
                })
            })
            .collect()
    }

    fn key(&self) -> &str {
        match self {
            Self::Set { key, .. } | Self::Delete { key } => key,
        }
    }
}

/// A property of an object; `undefined` counts as missing.
fn property<'a>(v: &'a Value, name: &str) -> Option<&'a Value> {
    match v {
        Value::Object(fields) => fields
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v)
            .filter(|v| !matches!(v, Value::Undefined)),
        _ => None,
    }
}

/// A TTL as `validateTtl` sees it: anything that is not a number fails, like NaN.
fn ttl_number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        _ => f64::NAN,
    }
}

/// The part of `validateTtl` that does not depend on the clock.
fn check_ttl(ttl: f64) -> Result<()> {
    if !ttl.is_finite() || ttl < 0.0 {
        return Err(CoreError::Range(
            "TTL must be a finite non-negative number of milliseconds".into(),
        ));
    }
    Ok(())
}

/// A record to write: full key, payload, expiry.
pub(crate) type NewRecord = (String, Vec<u8>, Option<u64>);

/// Keeps the last record of each key at the position of its first one, like a JS `Map`.
pub(crate) fn last_per_key<T>(items: Vec<(String, T)>) -> Vec<(String, T)> {
    let mut out: Vec<(String, T)> = Vec::with_capacity(items.len());
    let mut index = std::collections::HashMap::new();
    for (key, item) in items {
        match index.get(&key) {
            Some(&i) => out[i] = (key, item),
            None => {
                index.insert(key.clone(), out.len());
                out.push((key, item));
            }
        }
    }
    out
}

impl<S: Storage> Core<S> {
    /// `commitRecords`: deletes `deletes` and writes `records` (with their TTL rows) in one
    /// batch; the number of records plus deletes. Call inside the keys' locks.
    pub(crate) async fn commit_records(
        &self,
        records: Vec<NewRecord>,
        deletes: Vec<String>,
    ) -> Result<u32> {
        if records.is_empty() && deletes.is_empty() {
            return Ok(0);
        }
        let count = (records.len() + deletes.len()) as u32;
        let mut batch = Batch::new();
        for key in deletes {
            batch.delete(key);
        }
        for (key, payload, expires_at) in records {
            if let Some(at) = expires_at {
                batch.put(keys::ttl_index_key(at as i64, &key), Vec::new());
            }
            batch.put(key, encode_record(&payload, expires_at));
        }
        self.commit_counted(batch, false, false).await?;
        Ok(count)
    }

    /// The `NewRecord`s of `mset` / `msetnx` entries, the last entry of a key winning.
    fn mset_records(&self, entries: &[MSetEntry]) -> Result<Vec<NewRecord>> {
        let mut list = Vec::with_capacity(entries.len());
        for e in entries {
            let full = keys::storage_key("s", &e.key, None);
            let expires_at = e.ttl.map(|t| self.validate_ttl(t)).transpose()?;
            list.push((full, (encode_payload(&e.value), expires_at)));
        }
        Ok(last_per_key(list)
            .into_iter()
            .map(|(k, (p, at))| (k, p, at))
            .collect())
    }

    /// `mget`: the value of each string key, `None` where it is missing or expired. Expired
    /// records it meets are deleted with their TTL rows.
    #[ssdb_macros::operation(("mget", true))]
    pub async fn mget(&self, keys_in: &[String]) -> Result<Vec<Option<Value>>> {
        let full: Vec<String> = keys_in
            .iter()
            .map(|k| keys::storage_key("s", k, None))
            .collect();
        let _guard = self.locks.lock_many(&full).await;
        let raw = self
            .store
            .multi_get(full.iter().map(|k| k.as_bytes().to_vec()).collect())
            .await?;
        let now = self.now();
        let mut expired = Vec::new();
        let mut values = Vec::with_capacity(raw.len());
        for (key, raw) in full.iter().zip(raw) {
            let Some(raw) = raw else {
                values.push(None);
                continue;
            };
            let record = decode_record(&raw);
            match record.expires_at {
                Some(at) if at <= now => {
                    expired.push((key, at));
                    values.push(None);
                }
                _ => {
                    self.record_read(record.payload.len());
                    values.push(Some(decode_payload(record.payload)?))
                }
            }
        }
        if !expired.is_empty() {
            let mut batch = Batch::new();
            let expired_count = expired.len();
            for (key, at) in expired {
                batch.delete(key.as_str());
                batch.delete(keys::ttl_index_key(at as i64, key));
            }
            self.commit_batch(batch).await?;
            self.metrics.lock().unwrap().expired_keys += expired_count as u64;
        }
        Ok(values)
    }

    /// `mset`: writes every entry in one batch; the number of distinct keys written.
    #[ssdb_macros::operation(("mset", false))]
    pub async fn mset(&self, entries: &[MSetEntry]) -> Result<u32> {
        let records = self.mset_records(entries)?;
        let keys: Vec<&str> = records.iter().map(|(k, _, _)| k.as_str()).collect();
        let _guard = self.locks.lock_many(&keys).await;
        self.commit_records(records, Vec::new()).await
    }

    /// `msetnx`: like [`mset`](Self::mset), but writes nothing and returns 0 if any of the
    /// keys holds a live value.
    #[ssdb_macros::operation(("msetnx", false))]
    pub async fn msetnx(&self, entries: &[MSetEntry]) -> Result<u32> {
        let records = self.mset_records(entries)?;
        let keys: Vec<&str> = records.iter().map(|(k, _, _)| k.as_str()).collect();
        let _guard = self.locks.lock_many(&keys).await;
        let existing = self
            .store
            .multi_get(keys.iter().map(|k| k.as_bytes().to_vec()).collect())
            .await?;
        let now = self.now();
        let any_live = existing
            .iter()
            .flatten()
            .any(|raw| decode_record(raw).expires_at.is_none_or(|at| at > now));
        if any_live {
            return Ok(0);
        }
        self.commit_records(records, Vec::new()).await
    }

    /// `mdelete`: deletes the string keys in one batch; the number of distinct keys given,
    /// present or not (as 0.5 counts).
    #[ssdb_macros::operation(("mdelete", false))]
    pub async fn mdelete(&self, keys_in: &[String]) -> Result<u32> {
        let mut seen = std::collections::HashSet::new();
        let full: Vec<String> = keys_in
            .iter()
            .map(|k| keys::storage_key("s", k, None))
            .filter(|k| seen.insert(k.clone()))
            .collect();
        let _guard = self.locks.lock_many(&full).await;
        self.commit_records(Vec::new(), full).await
    }

    /// `batch`: sets and deletes of string keys in one atomic batch. The last operation on
    /// a key wins; the result is the number of distinct keys.
    #[ssdb_macros::operation(("batch", false))]
    pub async fn batch(&self, operations: &[WriteOp]) -> Result<u32> {
        let ops = last_per_key(
            operations
                .iter()
                .map(|op| (keys::storage_key("s", op.key(), None), op))
                .collect(),
        );
        let mut records = Vec::new();
        let mut deletes = Vec::new();
        for (full, op) in ops {
            match op {
                WriteOp::Delete { .. } => deletes.push(full),
                WriteOp::Set { value, ttl, .. } => {
                    let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
                    records.push((full, encode_payload(value), expires_at));
                }
            }
        }
        let mut all: Vec<&str> = records.iter().map(|(k, _, _)| k.as_str()).collect();
        all.extend(deletes.iter().map(String::as_str));
        let _guard = self.locks.lock_many(&all).await;
        self.commit_records(records, deletes).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_entry_wins_at_the_first_position() {
        let got = last_per_key(vec![
            ("a".to_string(), 1),
            ("b".to_string(), 2),
            ("a".to_string(), 3),
        ]);
        assert_eq!(got, [("a".to_string(), 3), ("b".to_string(), 2)]);
    }
}
