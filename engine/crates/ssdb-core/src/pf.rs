//! The Node 0.5 HyperLogLog commands store exact JSON identities in an array.
use std::collections::HashSet;

use ssdb_storage::Storage;

use crate::core::{Core, CoreError, Result};
use crate::js_json;
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

fn wrong_type() -> CoreError {
    CoreError::Type("WRONGTYPE Operation against a HyperLogLog key".into())
}

fn identity(value: &Value) -> Result<String> {
    if matches!(value, Value::Undefined) {
        return Err(CoreError::Syntax("\"undefined\" is not valid JSON".into()));
    }
    Ok(value.to_storage_json())
}

#[derive(Default)]
struct Union {
    seen: HashSet<String>,
    values: Vec<Value>,
}

impl Union {
    fn add(&mut self, values: &[Value]) -> Result<()> {
        for value in values {
            let encoded = identity(value)?;
            if self.seen.insert(encoded.clone()) {
                // JSON.parse(JSON.stringify(value)) also normalizes nested buffers and undefined.
                let parsed = js_json::parse(&encoded).map_err(|_| wrong_type())?;
                self.values.push(Value::from_js(parsed));
            }
        }
        Ok(())
    }
}

impl<S: Storage> Core<S> {
    /// Add JSON identities. Returns one if there was any new identity.
    #[ssdb_macros::operation(("pfadd", false))]
    pub async fn pfadd(&self, key: &str, values: &[Value]) -> Result<u8> {
        let full = keys::storage_key("pf", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let mut union = Union::default();
        if let Some(record) = &record {
            let Value::Array(current) = decode_payload(&record.payload)? else {
                return Err(wrong_type());
            };
            union.add(&current)?;
        }
        let before = union.values.len();
        union.add(values)?;
        let added = u8::from(union.values.len() != before);
        self.write_record(
            &full,
            &encode_payload(&Value::Array(union.values)),
            record.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(added)
    }

    /// Count distinct JSON identities across live arrays, skipping non-array records.
    #[ssdb_macros::operation(("pfcount", true))]
    pub async fn pfcount(&self, keys_in: &[String]) -> Result<usize> {
        let mut seen = HashSet::new();
        for key in keys_in {
            if let Some(record) = self
                .read_live_record(&keys::storage_key("pf", key, None))
                .await?
            {
                if let Value::Array(values) = decode_payload(&record.payload)? {
                    seen.extend(values.iter().map(Value::to_storage_json));
                }
            }
        }
        Ok(seen.len())
    }

    /// Merge destination and sources in order, keeping the destination's expiry.
    #[ssdb_macros::operation(("pfmerge", false))]
    pub async fn pfmerge(&self, destination: &str, sources: &[String]) -> Result<usize> {
        let full = keys::storage_key("pf", destination, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let current = self.read_live_record(&full).await?;
        let mut union = Union::default();
        if let Some(record) = &current {
            let Value::Array(values) = decode_payload(&record.payload)? else {
                return Err(wrong_type());
            };
            union.add(&values)?;
        }
        for source in sources {
            let source_full = keys::storage_key("pf", source, None);
            if source_full == full {
                continue;
            }
            if let Some(record) = self.read_live_record(&source_full).await? {
                let Value::Array(values) = decode_payload(&record.payload)? else {
                    return Err(wrong_type());
                };
                union.add(&values)?;
            }
        }
        let count = union.values.len();
        self.write_record(
            &full,
            &encode_payload(&Value::Array(union.values)),
            current.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(count)
    }
}
