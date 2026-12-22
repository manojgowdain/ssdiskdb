//! Hashes, as 0.5 stores them: one record per field, `h:<escaped name>:<field>`, each with
//! its own expiry. `hset`, `hget`, `hdel`, `hgetall`, `hmget`, `hmset`, `hexists`, `hlen`,
//! `hkeys`, `hvals` and `hincrby` (`legacy/node-0.x/core/index.ts`).
//!
//! **0.5 behaviour kept for parity:** `hset` and `hmset` do not read the field they replace,
//! so an old TTL index row stays behind (the sweeper checks the record first); `hgetall`,
//! `hkeys`, `hlen`, `hmget` and `hexists` skip expired fields without deleting them; a field
//! whose first character is above U+FFFF is not listed (the `\u{FFFF}` bound, see
//! `node_prefix_range`).

use ssdb_storage::{Direction, Storage};

use crate::codec::decode_record;
use crate::core::{
    Core, CoreError, Result, assert_safe_integer, is_safe_integer, node_prefix_range,
    stored_integer,
};
use crate::js_json::array_index;
use crate::keys;
use crate::multi::last_per_key;
use crate::scan::js_string;
use crate::value::{Value, decode_payload, encode_payload};

/// `entries` in the order JavaScript enumerates an object's keys: array-index keys first,
/// in numeric order, then the others in their order.
fn js_key_order<T>(entries: Vec<(String, T)>) -> Vec<(String, T)> {
    let (mut index, named): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|(k, _)| array_index(k).is_some());
    index.sort_by_key(|(k, _)| array_index(k));
    index.extend(named);
    index
}

/// The `fields` argument of `hmget` as 0.5 reads it: an array, each field made a string
/// as `String(field)` does.
pub fn hmget_fields_from_value(fields: &Value) -> Result<Vec<String>> {
    match fields {
        Value::Array(items) => Ok(items.iter().map(js_string).collect()),
        _ => Err(CoreError::Type("HMGET fields must be an array".into())),
    }
}

/// The `values` argument of `hmset` as 0.5 reads it (`Object.entries`): an object that is
/// not an array. A Buffer is an object too: its entries are its bytes.
pub fn hmset_values_from_value(values: &Value) -> Result<Vec<(String, Value)>> {
    match values {
        Value::Object(entries) => Ok(entries.clone()),
        Value::Bytes(bytes) => Ok(bytes
            .iter()
            .enumerate()
            .map(|(i, b)| (i.to_string(), Value::Number(f64::from(*b))))
            .collect()),
        _ => Err(CoreError::Type(
            "HMSET values must be an object of field: value".into(),
        )),
    }
}

impl<S: Storage> Core<S> {
    /// The live fields of hash `name` in storage order, with their raw records.
    async fn hash_records(&self, name: &str) -> Result<Vec<(String, Vec<u8>)>> {
        let prefix = keys::storage_key("h", name, None);
        let now = self.now();
        let rows = self
            .store
            .iter(node_prefix_range(&prefix), Direction::Forward, None, None)
            .await?;
        Ok(rows
            .into_iter()
            .filter(|(_, raw)| decode_record(raw).expires_at.is_none_or(|at| at > now))
            .map(|(k, raw)| {
                let field = String::from_utf8_lossy(&k[prefix.len()..]).into_owned();
                (field, raw)
            })
            .collect())
    }

    /// `hset`: writes one field, with an optional TTL in ms; always 1.
    #[ssdb_macros::operation(("hset", false))]
    pub async fn hset(
        &self,
        name: &str,
        field: &str,
        value: &Value,
        ttl: Option<f64>,
    ) -> Result<u32> {
        let full = keys::storage_key("h", name, Some(field));
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        let _guard = self.locks.lock(full.as_bytes()).await;
        self.write_record(&full, &encode_payload(value), expires_at, None)
            .await?;
        Ok(1)
    }

    /// `hget`: the value of one field, `None` if it is missing or expired (an expired field
    /// is deleted).
    #[ssdb_macros::operation(("hget", true))]
    pub async fn hget(&self, name: &str, field: &str) -> Result<Option<Value>> {
        let full = keys::storage_key("h", name, Some(field));
        let _guard = self.locks.lock(full.as_bytes()).await;
        match self.read_live_record(&full).await? {
            Some(r) => {
                self.record_read(r.payload.len());
                Ok(Some(decode_payload(&r.payload)?))
            }
            None => Ok(None),
        }
    }

    /// `hdel`: deletes one field; 1 if it was there and live, otherwise 0.
    #[ssdb_macros::operation(("hdel", false))]
    pub async fn hdel(&self, name: &str, field: &str) -> Result<u32> {
        let full = keys::storage_key("h", name, Some(field));
        let _guard = self.locks.lock(full.as_bytes()).await;
        self.remove_live_record(&full).await
    }

    /// `hgetall`: every live field and its value, in the order of the object 0.5 returns.
    #[ssdb_macros::operation(("hgetall", true))]
    pub async fn hgetall(&self, name: &str) -> Result<Vec<(String, Value)>> {
        let mut out = Vec::new();
        for (field, raw) in self.hash_records(name).await? {
            out.push((field, decode_payload(decode_record(&raw).payload)?));
        }
        Ok(js_key_order(out))
    }

    /// `hmget`: the value of each field in one read, `None` where it is missing or expired.
    #[ssdb_macros::operation(("hmget", true))]
    pub async fn hmget(&self, name: &str, fields: &[String]) -> Result<Vec<Option<Value>>> {
        if fields.is_empty() {
            return Ok(Vec::new());
        }
        let raw = self
            .store
            .multi_get(
                fields
                    .iter()
                    .map(|f| keys::storage_key("h", name, Some(f)).into_bytes())
                    .collect(),
            )
            .await?;
        let now = self.now();
        raw.into_iter()
            .map(|raw| match raw {
                Some(raw) => {
                    let record = decode_record(&raw);
                    if record.expires_at.is_some_and(|at| at <= now) {
                        Ok(None)
                    } else {
                        self.record_read(record.payload.len());
                        Ok(Some(decode_payload(record.payload)?))
                    }
                }
                None => Ok(None),
            })
            .collect()
    }

    /// `hmset`: writes several fields in one atomic batch, `ttl` applying to each; the
    /// number of fields written. A field given twice keeps its last value.
    #[ssdb_macros::operation(("hmset", false))]
    pub async fn hmset(
        &self,
        name: &str,
        values: &[(String, Value)],
        ttl: Option<f64>,
    ) -> Result<u32> {
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        let records: Vec<_> = last_per_key(
            values
                .iter()
                .map(|(f, v)| (keys::storage_key("h", name, Some(f)), v))
                .collect(),
        )
        .into_iter()
        .map(|(k, v)| (k, encode_payload(v), expires_at))
        .collect();
        if records.is_empty() {
            return Ok(0);
        }
        let keys: Vec<&str> = records.iter().map(|(k, _, _)| k.as_str()).collect();
        let _guard = self.locks.lock_many(&keys).await;
        self.commit_records(records, Vec::new()).await
    }

    /// `hexists`: true if the field is there and live.
    #[ssdb_macros::operation(("hexists", true))]
    pub async fn hexists(&self, name: &str, field: &str) -> Result<bool> {
        self.has_live_record(&keys::storage_key("h", name, Some(field)))
            .await
    }

    /// `hlen`: the number of live fields.
    #[ssdb_macros::operation(("hlen", true))]
    pub async fn hlen(&self, name: &str) -> Result<usize> {
        Ok(self.hash_records(name).await?.len())
    }

    /// `hkeys`: the live field names, in storage order.
    #[ssdb_macros::operation(("hkeys", true))]
    pub async fn hkeys(&self, name: &str) -> Result<Vec<String>> {
        Ok(self
            .hash_records(name)
            .await?
            .into_iter()
            .map(|(f, _)| f)
            .collect())
    }

    /// `hvals`: the values of [`hgetall`](Self::hgetall), in its order.
    #[ssdb_macros::operation(("hvals", true))]
    pub async fn hvals(&self, name: &str) -> Result<Vec<Value>> {
        Ok(self
            .hgetall(name)
            .await?
            .into_iter()
            .map(|(_, v)| v)
            .collect())
    }

    /// `hincrby`: adds `amount` to an integer field (missing counts as 0), keeping its
    /// expiry; the new value.
    #[ssdb_macros::operation(("hincrby", false))]
    pub async fn hincrby(&self, name: &str, field: &str, amount: f64) -> Result<f64> {
        assert_safe_integer(amount)?;
        let full = keys::storage_key("h", name, Some(field));
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let current = match &record {
            Some(r) => stored_integer(&decode_payload(&r.payload)?)?,
            None => 0.0,
        };
        let next = current + amount;
        if !is_safe_integer(next) {
            return Err(CoreError::Range(
                "Hash increment exceeds the safe integer range".into(),
            ));
        }
        self.write_record(
            &full,
            &encode_payload(&Value::Number(next)),
            record.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_keys_come_first_in_numeric_order() {
        let got = js_key_order(vec![
            ("b".to_string(), ()),
            ("10".to_string(), ()),
            ("2".to_string(), ()),
            ("01".to_string(), ()),
        ]);
        let keys: Vec<&str> = got.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, ["2", "10", "b", "01"]);
    }
}
