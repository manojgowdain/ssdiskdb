//! GCRA rate limiting and local refusal statistics.
use crate::core::{Core, CoreError, Result, is_safe_integer};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};
use ssdb_storage::Storage;
use std::collections::VecDeque;

#[derive(Default)]
pub(crate) struct Activity {
    checks: u64,
    refused: u64,
    // Oldest refusal first. A successful check never refreshes a key.
    recent: VecDeque<(String, u64)>,
}

impl Activity {
    fn record(&mut self, key: &str, allowed: bool) {
        self.checks += 1;
        if allowed {
            return;
        }
        self.refused += 1;
        let (name, count) = self
            .recent
            .iter()
            .position(|(k, _)| k == key)
            .and_then(|i| self.recent.remove(i))
            .unwrap_or_else(|| (key.to_owned(), 0));
        self.recent.push_back((name, count + 1));
        if self.recent.len() > 100 {
            self.recent.pop_front();
        }
    }
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    if let Value::Object(entries) = value {
        for (k, v) in entries {
            if k == name {
                return v;
            }
        }
    }
    &Value::Undefined
}

impl<S: Storage> Core<S> {
    pub(crate) fn rate_totals(&self) -> (u64, u64) {
        let a = self.rate_limits.lock().unwrap();
        (a.checks, a.refused)
    }
    /// Local only. This report can contain keys from other namespaces.
    pub fn rate_limit_activity(&self, top: Option<usize>) -> Value {
        let activity = self.rate_limits.lock().unwrap();
        let mut ranked: Vec<_> = activity.recent.iter().rev().collect();
        ranked.sort_by_key(|(_, count)| std::cmp::Reverse(*count));
        let rows = ranked
            .into_iter()
            .take(top.unwrap_or(10))
            .map(|(key, count)| {
                let name = keys::split_namespace(key);
                Value::Object(vec![
                    ("namespace".into(), Value::String(name.server)),
                    ("key".into(), Value::String(name.key)),
                    ("refused".into(), Value::Number(*count as f64)),
                ])
            })
            .collect();
        Value::Object(vec![
            ("checks".into(), Value::Number(activity.checks as f64)),
            ("refused".into(), Value::Number(activity.refused as f64)),
            ("topRefused".into(), Value::Array(rows)),
        ])
    }

    /// Consume capacity, or probe without writing when cost is zero.
    #[ssdb_macros::operation(("rateLimit", false))]
    pub async fn rate_limit(&self, key: &str, options: &Value) -> Result<Value> {
        let integer = |name: &str, min: u128, default: Option<u128>| {
            match field(options, name) {
                Value::Number(n) if is_safe_integer(*n) && *n >= min as f64 => {
                    return Ok(*n as u128);
                }
                Value::Null | Value::Undefined => {
                    if let Some(n) = default {
                        return Ok(n);
                    }
                }
                _ => {}
            }
            Err(CoreError::Range(format!(
                "rateLimit {name} must be an integer of at least {min}"
            )))
        };
        let limit = integer("limit", 1, None)?;
        let period = integer("period", 1, None)?;
        let burst = integer("burst", 1, Some(limit))?;
        let cost = integer("cost", 0, Some(1))?;
        let full = keys::storage_key("rl", key, None);
        let guard = self.locks.lock(full.as_bytes()).await;
        let now = self.now();
        // One unit is 1/limit ms. Only convert to floating point at the
        // record boundary so fractional intervals allow the entire burst.
        let start = u128::from(now) * limit;
        let capacity = period * burst;
        let mut debt = 0;
        if let Some(record) = self.read_live_record(&full).await? {
            let stored = decode_payload(&record.payload)?;
            if let Value::Number(tat) = field(&stored, "tat") {
                if tat.is_finite() {
                    debt = ((*tat * limit as f64).round() as u128).saturating_sub(start);
                }
            }
        }
        let ms = |units: u128| units.div_ceil(limit);
        let requested = debt.saturating_add(period * cost);
        let retry = if cost > burst {
            -1.0
        } else if requested > capacity {
            ms(requested - capacity) as f64
        } else {
            debt = requested;
            0.0
        };
        let allowed = retry == 0.0;
        let reset = ms(debt);
        if allowed && cost > 0 {
            let value = Value::Object(vec![
                (
                    "tat".into(),
                    Value::Number((start + debt) as f64 / limit as f64),
                ),
                ("limit".into(), Value::Number(limit as f64)),
                ("period".into(), Value::Number(period as f64)),
                ("burst".into(), Value::Number(burst as f64)),
            ]);
            let expiry = u64::try_from(u128::from(now) + reset.max(1))
                .map_err(|_| CoreError::Range("rateLimit expiry out of range".into()))?;
            self.write_record(&full, &encode_payload(&value), Some(expiry), None)
                .await?;
        }
        drop(guard);
        self.rate_limits.lock().unwrap().record(key, allowed);
        Ok(Value::Object(vec![
            ("allowed".into(), Value::Bool(allowed)),
            ("limit".into(), Value::Number(limit as f64)),
            (
                "remaining".into(),
                Value::Number((capacity.saturating_sub(debt) / period) as f64),
            ),
            ("retryAfter".into(), Value::Number(retry)),
            ("resetAfter".into(), Value::Number(reset as f64)),
        ]))
    }
}

#[test]
fn rate_limit_activity_evicts_oldest_refusal() {
    let mut activity = Activity::default();
    for i in 0..100 {
        activity.record(&i.to_string(), false);
    }
    activity.record("0", false);
    activity.record("1", true);
    activity.record("100", false);
    assert_eq!(activity.recent.len(), 100);
    assert_eq!(activity.recent[0].0, "2");
    assert_eq!(activity.recent[98], ("0".into(), 2));
    assert_eq!((activity.checks, activity.refused), (103, 102));
}
