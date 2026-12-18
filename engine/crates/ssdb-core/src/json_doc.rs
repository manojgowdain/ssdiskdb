//! Dotted JSON paths supported by Node 0.5. Reads and writes use own properties only.
use crate::core::{Core, CoreError, Result};
use crate::js_json::{JsValue, array_index};
use crate::keys;
use crate::scan::js_string;
use crate::value::{Value, decode_payload, encode_payload};
use ssdb_storage::Storage;

fn quoted(s: &str) -> String {
    JsValue::String(s.into()).to_string()
}

/// Split a document path, rejecting prototype-chain segments and empty components.
pub fn parse_path(path: &Value) -> Result<Vec<&str>> {
    let text = match path {
        Value::Undefined | Value::Null => return Ok(vec![]),
        Value::String(s) if s.is_empty() || s == "$" => return Ok(vec![]),
        Value::String(s) => s,
        _ => return Err(CoreError::Type("JSON path must be a string".into())),
    };
    let body = text
        .strip_prefix("$.")
        .or_else(|| text.strip_prefix('$'))
        .unwrap_or(text);
    let segments: Vec<_> = body.split('.').collect();
    for segment in &segments {
        if segment.is_empty() || matches!(*segment, "__proto__" | "constructor" | "prototype") {
            return Err(CoreError::Type(format!(
                "Invalid JSON path segment: {}",
                quoted(segment)
            )));
        }
    }
    Ok(segments)
}

fn own(value: &Value, key: &str) -> Option<Value> {
    match value {
        Value::Object(entries) => entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone()),
        Value::Array(items) if key == "length" => Some(Value::Number(items.len() as f64)),
        Value::Array(items) => array_index(key)
            .and_then(|i| items.get(i as usize))
            .cloned(),
        Value::Bytes(bytes) => array_index(key)
            .and_then(|i| bytes.get(i as usize))
            .map(|b| Value::Number(f64::from(*b))),
        _ => None,
    }
}

fn get_path(document: &Value, path: &[&str]) -> Option<Value> {
    let mut cursor = document.clone();
    for segment in path {
        cursor = own(&cursor, segment)?;
    }
    Some(cursor)
}

fn is_container(value: &Value) -> bool {
    matches!(value, Value::Object(_) | Value::Array(_) | Value::Bytes(_))
}

fn segment_error(key: &str) -> CoreError {
    CoreError::Type(format!(
        "ERR JSON path segment {} is not an object or array",
        quoted(key)
    ))
}

fn js_number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(*b),
        Value::Undefined => f64::NAN,
        _ => {
            let text = js_string(v);
            let text = text.trim();
            if text.is_empty() {
                return 0.0;
            }
            for (prefix, radix) in [
                ("0x", 16),
                ("0X", 16),
                ("0o", 8),
                ("0O", 8),
                ("0b", 2),
                ("0B", 2),
            ] {
                if let Some(digits) = text.strip_prefix(prefix) {
                    return u64::from_str_radix(digits, radix).map_or(f64::NAN, |n| n as f64);
                }
            }
            text.parse().unwrap_or(f64::NAN)
        }
    }
}

fn grow(items: &mut Vec<Value>, len: usize) -> Result<()> {
    if len <= items.len() {
        items.truncate(len);
        return Ok(());
    }
    // Node cannot serialize an array whose minimum JSON string exceeds V8's string limit.
    if len > 268_435_440 {
        return Err(CoreError::Range("Invalid string length".into()));
    }
    items
        .try_reserve(len - items.len())
        .map_err(|_| CoreError::Range("Invalid string length".into()))?;
    items.resize(len, Value::Null);
    Ok(())
}

fn set_path(document: &mut Value, path: &[&str], value: Value) -> Result<()> {
    let Some((&key, rest)) = path.split_first() else {
        *document = value;
        return Ok(());
    };
    if !is_container(document) {
        return Err(CoreError::Type(
            "ERR the JSON document is not an object or array".into(),
        ));
    }
    // Descending through a missing property creates a plain object.
    let next = if rest.is_empty() {
        value
    } else {
        let mut next = own(document, key).unwrap_or(Value::Undefined);
        if next == Value::Undefined {
            next = Value::Object(vec![]);
        }
        if !is_container(&next) {
            return Err(segment_error(key));
        }
        set_path(&mut next, rest, value)?;
        next
    };
    match document {
        Value::Object(entries) => {
            if let Some((_, slot)) = entries.iter_mut().find(|(k, _)| k == key) {
                *slot = next;
            } else {
                entries.push((key.into(), next));
            }
        }
        Value::Array(items) if key == "length" => {
            let len = js_number(&next);
            if !len.is_finite() || len.fract() != 0.0 || len < 0.0 || len > u32::MAX as f64 {
                return Err(CoreError::Range("Invalid array length".into()));
            }
            grow(items, len as usize)?;
        }
        Value::Array(items) => {
            if let Some(i) = array_index(key) {
                let i = i as usize;
                if i >= items.len() {
                    grow(items, i + 1)?;
                }
                items[i] = next;
            }
            // Non-index properties of JS arrays are omitted by JSON.stringify.
        }
        Value::Bytes(bytes) => {
            if let Some(i) = array_index(key)
                .map(|i| i as usize)
                .filter(|i| *i < bytes.len())
            {
                let n = js_number(&next);
                bytes[i] = if n.is_finite() {
                    n.trunc().rem_euclid(256.0) as u8
                } else {
                    0
                };
            }
        }
        _ => unreachable!(),
    }
    Ok(())
}

fn delete_path(document: &mut Value, path: &[&str]) -> Result<bool> {
    let Some((&key, rest)) = path.split_first() else {
        return Ok(false);
    };
    if own(document, key).is_none_or(|v| v == Value::Undefined) {
        return Ok(false);
    }
    match document {
        Value::Object(entries) => {
            let index = entries.iter().position(|(k, _)| k == key).unwrap();
            if rest.is_empty() {
                entries.remove(index);
                Ok(true)
            } else {
                delete_path(&mut entries[index].1, rest)
            }
        }
        Value::Array(items) if key == "length" => {
            if rest.is_empty() {
                Err(CoreError::Type(
                    "Cannot delete property 'length' of [object Array]".into(),
                ))
            } else {
                Ok(false)
            }
        }
        Value::Array(items) => {
            let index = array_index(key).unwrap() as usize;
            if rest.is_empty() {
                items.remove(index);
                Ok(true)
            } else {
                delete_path(&mut items[index], rest)
            }
        }
        Value::Bytes(_) => {
            if rest.is_empty() {
                Err(CoreError::Type(format!(
                    "Cannot delete property '{key}' of [object Uint8Array]"
                )))
            } else {
                Ok(false)
            }
        }
        _ => Ok(false),
    }
}

impl<S: Storage> Core<S> {
    /// Set the entire document (clears TTL) or update a dotted path (keeps TTL).
    #[ssdb_macros::operation(("jsonset", false))]
    pub async fn jsonset(&self, key: &str, value: &Value, path: &Value) -> Result<bool> {
        let segments = parse_path(path)?;
        let full = keys::storage_key("json", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let expires = record.as_ref().and_then(|r| r.expires_at);
        if segments.is_empty() {
            self.write_record(&full, &encode_payload(value), None, expires)
                .await?;
        } else {
            let mut document = match &record {
                Some(r) => decode_payload(&r.payload)?,
                None => Value::Object(vec![]),
            };
            set_path(&mut document, &segments, value.clone())?;
            self.write_record(&full, &encode_payload(&document), expires, None)
                .await?;
        }
        Ok(true)
    }

    /// Get the entire document or its own value at a dotted path.
    #[ssdb_macros::operation(("jsonget", true))]
    pub async fn jsonget(&self, key: &str, path: &Value) -> Result<Option<Value>> {
        let segments = parse_path(path)?;
        let full = keys::storage_key("json", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        match self.read_live_record(&full).await? {
            None => Ok(None),
            Some(r) => Ok(get_path(&decode_payload(&r.payload)?, &segments)),
        }
    }

    /// Delete the whole document or one path. Numeric array paths splice the array.
    #[ssdb_macros::operation(("jsondel", false))]
    pub async fn jsondel(&self, key: &str, path: &Value) -> Result<u32> {
        let segments = parse_path(path)?;
        let full = keys::storage_key("json", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        if segments.is_empty() {
            return self.remove_live_record(&full).await;
        }
        let Some(record) = self.read_live_record(&full).await? else {
            return Ok(0);
        };
        let mut document = decode_payload(&record.payload)?;
        if !delete_path(&mut document, &segments)? {
            return Ok(0);
        }
        self.write_record(&full, &encode_payload(&document), record.expires_at, None)
            .await?;
        Ok(1)
    }
}
