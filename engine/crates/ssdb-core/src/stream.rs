//! Node 0.5 streams are arrays of entries, ordered by millisecond and sequence.
use ssdb_storage::Storage;

use crate::core::{Core, CoreError, Result, is_safe_integer};
use crate::js_json::number_to_string;
use crate::keys;
use crate::scan::js_string;
use crate::value::{Value, decode_payload, encode_payload};

#[derive(Debug, Clone, Copy, PartialEq, PartialOrd)]
pub(crate) struct Id {
    pub(crate) ms: f64,
    pub(crate) seq: f64,
}
impl std::fmt::Display for Id {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{}-{}",
            number_to_string(self.ms),
            number_to_string(self.seq)
        )
    }
}

const MAX: f64 = 9_007_199_254_740_991.0;
pub(crate) const ZERO: Id = Id { ms: 0.0, seq: 0.0 };
pub(crate) const TOP: Id = Id { ms: MAX, seq: MAX };

fn invalid() -> CoreError {
    CoreError::Type("ERR Invalid stream ID specified as stream command argument".into())
}

pub(crate) fn parse_id(text: &str) -> Result<Id> {
    fn part(s: &str) -> Result<f64> {
        if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(invalid());
        }
        let value = s.parse::<f64>().map_err(|_| invalid())?;
        if !is_safe_integer(value) {
            return Err(invalid());
        }
        Ok(value)
    }
    let (ms, seq) = text.split_once('-').unwrap_or((text, "0"));
    Ok(Id {
        ms: part(ms)?,
        seq: part(seq)?,
    })
}

fn parse_value_id(value: &Value) -> Result<Id> {
    match value {
        Value::String(s) => parse_id(s),
        _ => Err(invalid()),
    }
}

pub(crate) fn stored_id(entry: &Value) -> Id {
    let id = match entry {
        Value::Object(fields) => fields
            .iter()
            .find(|(key, _)| key == "id")
            .map(|(_, v)| js_string(v))
            .unwrap_or_default(),
        _ => String::new(),
    };
    // Older versions accepted arbitrary ID strings; use zero for missing or NaN parts.
    let mut parts = id.split('-');
    fn part(text: Option<&str>) -> f64 {
        let n = text.unwrap_or("").trim().parse::<f64>().unwrap_or(0.0);
        if n.is_nan() { 0.0 } else { n }
    }
    Id {
        ms: part(parts.next()),
        seq: part(parts.next()),
    }
}

pub(crate) fn bound(value: &Value, end: bool) -> Result<(Id, bool)> {
    let Value::String(text) = value else {
        return Err(invalid());
    };
    if !end && text == "-" {
        return Ok((ZERO, false));
    }
    if end && text == "+" {
        return Ok((TOP, false));
    }
    let (text, exclusive) = text
        .strip_prefix('(')
        .map_or((text.as_str(), false), |s| (s, true));
    let mut id = parse_id(text)?;
    if end && !text.contains('-') {
        id.seq = MAX;
    }
    Ok((id, exclusive))
}

pub(crate) fn array(value: Value) -> Result<Vec<Value>> {
    match value {
        Value::Array(entries) => Ok(entries),
        _ => Err(CoreError::Type(
            "WRONGTYPE Operation against a stream key".into(),
        )),
    }
}

fn limit(entries: &mut Vec<Value>, count: Option<f64>) {
    if let Some(count) = count.filter(|n| *n > 0.0) {
        entries.truncate(count as usize);
    }
}

impl<S: Storage> Core<S> {
    /// Append an entry using an automatic, partial, or explicit stream ID.
    #[ssdb_macros::operation(("xadd", false))]
    pub async fn xadd(&self, key: &str, fields: &Value, id: &Value) -> Result<String> {
        let full = keys::storage_key("x", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let mut entries = match &record {
            Some(r) => array(decode_payload(&r.payload)?)?,
            None => vec![],
        };
        let last = entries.last().map(stored_id);
        let next = if matches!(id, Value::Undefined) || matches!(id,Value::String(s) if s=="*") {
            let now = self.now() as f64;
            match last.filter(|last| now <= last.ms) {
                Some(last) => Id {
                    ms: last.ms,
                    seq: last.seq + 1.0,
                },
                None => Id { ms: now, seq: 0.0 },
            }
        } else if let Value::String(s) = id {
            if let Some(prefix) = s.strip_suffix("-*") {
                let ms = parse_id(prefix)?.ms;
                Id {
                    ms,
                    seq: last
                        .filter(|last| last.ms == ms)
                        .map_or(if ms == 0.0 { 1.0 } else { 0.0 }, |last| last.seq + 1.0),
                }
            } else {
                let next = parse_id(s)?;
                if next == ZERO {
                    return Err(CoreError::Type(
                        "ERR The ID specified in XADD must be greater than 0-0".into(),
                    ));
                }
                next
            }
        } else {
            return Err(invalid());
        };
        if last.is_some_and(|last| next <= last) {
            return Err(CoreError::Type(
                "ERR The ID specified in XADD is equal or smaller than the target stream top item"
                    .into(),
            ));
        }
        let id = format!(
            "{}-{}",
            number_to_string(next.ms),
            number_to_string(next.seq)
        );
        entries.push(Value::Object(vec![
            ("id".into(), Value::String(id.clone())),
            ("fields".into(), fields.clone()),
        ]));
        self.write_record(
            &full,
            &encode_payload(&Value::Array(entries)),
            record.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(id)
    }

    async fn stream_entries(&self, key: &str) -> Result<Vec<Value>> {
        let full = keys::storage_key("x", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        match self.read_live_record(&full).await? {
            None => Ok(vec![]),
            Some(r) => array(decode_payload(&r.payload)?),
        }
    }

    /// Read an inclusive range, using parenthesized bounds for exclusive endpoints.
    #[ssdb_macros::operation(("xrange", true))]
    pub async fn xrange(
        &self,
        key: &str,
        start: &Value,
        end: &Value,
        count: Option<f64>,
    ) -> Result<Vec<Value>> {
        let (from, exclude_from) = bound(start, false)?;
        let (to, exclude_to) = bound(end, true)?;
        let mut entries = self.stream_entries(key).await?;
        entries.retain(|entry| {
            let id = stored_id(entry);
            (id > from || (!exclude_from && id == from)) && (id < to || (!exclude_to && id == to))
        });
        limit(&mut entries, count);
        Ok(entries)
    }

    /// Return entries strictly after each requested ID, in stream request order.
    #[ssdb_macros::operation(("xread", true))]
    pub async fn xread(
        &self,
        streams: &[(String, Value)],
        count: Option<f64>,
    ) -> Result<Vec<Value>> {
        let mut results = Vec::new();
        for (key, start) in streams {
            if matches!(start,Value::String(s) if s=="$") {
                continue;
            }
            let after = parse_value_id(start)?;
            let mut entries = self.stream_entries(key).await?;
            entries.retain(|entry| stored_id(entry) > after);
            limit(&mut entries, count);
            if !entries.is_empty() {
                results.push(Value::Object(vec![
                    ("key".into(), Value::String(key.clone())),
                    ("entries".into(), Value::Array(entries)),
                ]));
            }
        }
        Ok(results)
    }
}
