//! Atomic check-and-write requests and compare-and-set, matching Node 0.5.
use std::collections::HashMap;

use ssdb_storage::{Batch, Storage};

use crate::codec::{decode_record, encode_record};
use crate::core::{
    Core, CoreError, Record, Result, assert_safe_integer, is_safe_integer, stored_integer,
};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

fn prop<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    prop(value, key).unwrap_or(&Value::Undefined)
}

fn is_object(v: &Value) -> bool {
    matches!(v, Value::Object(_) | Value::Array(_) | Value::Bytes(_))
}

fn number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        _ => f64::NAN,
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Undefined | Value::Null | Value::Bool(false) => false,
        Value::Number(n) => *n != 0.0 && !n.is_nan(),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

fn address(key: &Value, field: &Value, label: &str) -> Result<String> {
    let Value::String(key) = key else {
        return Err(CoreError::Type(format!("{label}: key must be a string")));
    };
    match field {
        Value::Undefined => Ok(keys::storage_key("s", key, None)),
        Value::String(field) => Ok(keys::storage_key("h", key, Some(field))),
        _ => Err(CoreError::Type(format!("{label}: field must be a string"))),
    }
}

// Node's isDeepStrictEqual ignores object property order, distinguishes Buffers from
// plain objects, and uses Object.is for numbers (including negative zero).
fn equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(a), Value::Number(b)) => {
            a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| equal(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            if a.len() != b.len() {
                return false;
            }
            let right: HashMap<_, _> = b.iter().map(|(k, v)| (k, v)).collect();
            a.iter()
                .all(|(k, v)| right.get(k).is_some_and(|other| equal(v, other)))
        }
        _ => a == b,
    }
}

enum Test<'a> {
    Exists(bool),
    Equals(&'a Value),
}

struct Check<'a> {
    key: String,
    test: Test<'a>,
}

enum Operation<'a> {
    Set { value: &'a Value, keep_ttl: bool },
    Delete,
    Increment(f64),
}

struct Plan<'a> {
    key: String,
    operation: Operation<'a>,
    expires_at: Option<u64>,
}

struct View {
    live: Option<Record>,
    existed: bool,
    original_expiry: Option<u64>,
    dirty: bool,
}

fn outcome(failed: Option<usize>, results: Vec<Value>) -> Value {
    let mut entries = vec![("ok".into(), Value::Bool(failed.is_none()))];
    if let Some(index) = failed {
        entries.push(("failedCheck".into(), Value::Number(index as f64)));
    }
    entries.push(("results".into(), Value::Array(results)));
    Value::Object(entries)
}

fn parse_checks(checks: &[Value]) -> Result<Vec<Check<'_>>> {
    checks
        .iter()
        .enumerate()
        .map(|(index, check)| {
            let label = format!("checks[{index}]");
            if !is_object(check) {
                return Err(CoreError::Type(format!("{label} must be an object")));
            }
            let test = match (prop(check, "exists"), prop(check, "equals")) {
                (Some(Value::Bool(exists)), None) => Test::Exists(*exists),
                (Some(_), None) => {
                    return Err(CoreError::Type(format!("{label}.exists must be a boolean")));
                }
                (None, Some(expected)) => Test::Equals(expected),
                _ => {
                    return Err(CoreError::Type(format!(
                        "{label} needs exactly one of exists or equals"
                    )));
                }
            };
            Ok(Check {
                key: address(field(check, "key"), field(check, "field"), &label)?,
                test,
            })
        })
        .collect()
}

impl<S: Storage> Core<S> {
    fn parse_plans<'a>(&self, operations: &'a [Value]) -> Result<Vec<Plan<'a>>> {
        operations.iter().enumerate().map(|(index,op)|{
            let label=format!("operations[{index}]");
            if !is_object(op){return Err(CoreError::Type(format!("{label} must be an object")));}
            let ttl=field(op,"ttl");
            let expires_at=if matches!(ttl,Value::Undefined){None}else{Some(self.validate_ttl(number(ttl))?)};
            let kind=field(op,"type");
            let (operation,hash)=match kind{
                Value::String(kind) if kind=="set"||kind=="hset"=>{
                    let keep_ttl=kind=="set"&&truthy(field(op,"keepTtl"));
                    if keep_ttl&&expires_at.is_some(){return Err(CoreError::Type(format!("{label}: keepTtl and ttl cannot be combined")));}
                    (Operation::Set{value:field(op,"value"),keep_ttl},kind=="hset")
                }
                Value::String(kind) if kind=="delete"||kind=="hdel"=>(Operation::Delete,kind=="hdel"),
                Value::String(kind) if kind=="incr"||kind=="hincrby"=>{
                    // The Node implementation resolves the address before the increment.
                    let key=address(field(op,"key"),if kind=="hincrby"{field(op,"field")}else{&Value::Undefined},&label)?;
                    let by=match field(op,"by"){Value::Undefined|Value::Null=>1.0,v=>assert_safe_integer(number(v))?};
                    return Ok(Plan{key,operation:Operation::Increment(by),expires_at});
                }
                _=>{
                    let kind=if matches!(kind,Value::Undefined){"undefined".into()}else{kind.to_storage_json()};
                    return Err(CoreError::Type(format!("{label}: unknown type {kind}; expected set, delete, incr, hset, hdel or hincrby")));
                }
            };
            let key=address(field(op,"key"),if hash{field(op,"field")}else{&Value::Undefined},&label)?;
            Ok(Plan{key,operation,expires_at})
        }).collect()
    }

    /// Validate a request, check the original snapshot, apply all operations to an
    /// in-memory view, then commit the affected records and TTL rows in one write batch.
    #[ssdb_macros::operation(("atomic", false))]
    pub async fn atomic(&self, request: &Value) -> Result<Value> {
        let Some(Value::Array(operations)) = prop(request, "operations") else {
            return Err(CoreError::Type(
                "atomic() takes { checks?: [...], operations: [...] }".into(),
            ));
        };
        let checks = match field(request, "checks") {
            Value::Undefined | Value::Null => &[][..],
            Value::Array(checks) => checks.as_slice(),
            _ => return Err(CoreError::Type("atomic() checks must be an array".into())),
        };
        if checks.len().saturating_add(operations.len()) > 10_000 {
            return Err(CoreError::Range(
                "atomic() accepts at most 10000 checks and operations together".into(),
            ));
        }
        let checks = parse_checks(checks)?;
        let plans = self.parse_plans(operations)?;
        let mut full: Vec<String> = checks
            .iter()
            .map(|c| c.key.clone())
            .chain(plans.iter().map(|p| p.key.clone()))
            .collect();
        full.sort_unstable();
        full.dedup();
        let _guard = self.locks.lock_many(&full).await;
        let stored = self
            .store
            .multi_get(full.iter().map(|key| key.as_bytes().to_vec()).collect())
            .await?;
        let now = self.now();
        let mut views: HashMap<_, _> = full
            .iter()
            .cloned()
            .zip(stored)
            .map(|(key, raw)| {
                let original = raw.map(|raw| {
                    let d = decode_record(&raw);
                    Record {
                        payload: d.payload.to_vec(),
                        expires_at: d.expires_at,
                    }
                });
                let existed = original.is_some();
                let original_expiry = original.as_ref().and_then(|r| r.expires_at);
                let live = original.filter(|r| r.expires_at.is_none_or(|at| at > now));
                (
                    key,
                    View {
                        live,
                        existed,
                        original_expiry,
                        dirty: false,
                    },
                )
            })
            .collect();
        for (index, check) in checks.iter().enumerate() {
            let view = &views[&check.key];
            let holds = match check.test {
                Test::Exists(exists) => view.live.is_some() == exists,
                Test::Equals(expected) => match &view.live {
                    None => false,
                    Some(r) => equal(&decode_payload(&r.payload)?, expected),
                },
            };
            if !holds {
                return Ok(outcome(Some(index), vec![]));
            }
        }
        let mut results = Vec::with_capacity(plans.len());
        for plan in plans {
            let view = views.get_mut(&plan.key).expect("planned key has a view");
            let result = match plan.operation {
                Operation::Set { value, keep_ttl } => {
                    let expires_at = if keep_ttl {
                        view.live.as_ref().and_then(|r| r.expires_at)
                    } else {
                        plan.expires_at
                    };
                    view.live = Some(Record {
                        payload: encode_payload(value),
                        expires_at,
                    });
                    1.0
                }
                Operation::Delete => {
                    if view.live.take().is_some() {
                        1.0
                    } else {
                        0.0
                    }
                }
                Operation::Increment(by) => {
                    let (current, expires_at) = match &view.live {
                        Some(r) => (stored_integer(&decode_payload(&r.payload)?)?, r.expires_at),
                        None => (0.0, None),
                    };
                    let next = current + by;
                    if !is_safe_integer(next) {
                        return Err(CoreError::Range(
                            "ERR increment or decrement would overflow".into(),
                        ));
                    }
                    view.live = Some(Record {
                        payload: encode_payload(&Value::Number(next)),
                        expires_at,
                    });
                    next
                }
            };
            view.dirty = true;
            results.push(Value::Number(result));
        }
        let mut batch = Batch::new();
        for (key, view) in views {
            if !view.dirty {
                continue;
            }
            if let Some(previous) = view.original_expiry {
                if view.live.as_ref().and_then(|r| r.expires_at) != Some(previous) {
                    batch.delete(keys::ttl_index_key(previous as i64, &key));
                }
            }
            match view.live {
                None if view.existed => {
                    batch.delete(key);
                }
                Some(record) => {
                    if let Some(at) = record.expires_at {
                        batch.put(keys::ttl_index_key(at as i64, &key), Vec::new());
                    }
                    batch.put(key, encode_record(&record.payload, record.expires_at));
                }
                None => {}
            }
        }
        self.commit_counted(batch, false, false).await?;
        Ok(outcome(None, results))
    }

    /// Compare the current value deeply and set it atomically if the comparison succeeds.
    /// An undefined expected value tests for absence.
    #[ssdb_macros::operation(("cas", false))]
    pub async fn cas(
        &self,
        key: &str,
        expected: &Value,
        value: &Value,
        ttl: Option<f64>,
    ) -> Result<bool> {
        let check = Value::Object(vec![
            ("key".into(), Value::String(key.into())),
            if matches!(expected, Value::Undefined) {
                ("exists".into(), Value::Bool(false))
            } else {
                ("equals".into(), expected.clone())
            },
        ]);
        let op = Value::Object(vec![
            ("type".into(), Value::String("set".into())),
            ("key".into(), Value::String(key.into())),
            ("value".into(), value.clone()),
            ("ttl".into(), ttl.map_or(Value::Undefined, Value::Number)),
        ]);
        let result = self
            .atomic(&Value::Object(vec![
                ("checks".into(), Value::Array(vec![check])),
                ("operations".into(), Value::Array(vec![op])),
            ]))
            .await?;
        Ok(matches!(field(&result, "ok"), Value::Bool(true)))
    }
}
