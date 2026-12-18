//! Runs a golden script (`tests/golden/run-script.cjs`) on a Rust `Core` and compares every
//! result and the final records with what Node 0.5 did.

#![allow(dead_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use ssdb_core::core::{Core, CoreError, CoreOptions, DelOptions, SetOptions};
use ssdb_core::hash::{hmget_fields_from_value, hmset_values_from_value};
use ssdb_core::js_json::{self, JsObject, JsValue};
use ssdb_core::multi::{MSetEntry, WriteOp};
use ssdb_core::scan::{KeyPageOptions, ScanEntry, ScanKeysOptions, ScanOptions};
use ssdb_core::value::Value;
use ssdb_storage::{Direction, KeyRange, MemStorage, Storage};

pub fn get<'a>(v: &'a JsValue, key: &str) -> Option<&'a JsValue> {
    match v {
        JsValue::Object(o) => o.get(key),
        _ => None,
    }
}

pub fn arr(v: Option<&JsValue>) -> &[JsValue] {
    match v {
        Some(JsValue::Array(a)) => a,
        other => panic!("expected an array, got {other:?}"),
    }
}

pub fn s(v: &JsValue) -> &str {
    match v {
        JsValue::String(s) => s,
        other => panic!("expected a string, got {other}"),
    }
}

/// A number argument; `null` is how JSON wrote NaN or an infinity.
pub fn num(v: &JsValue) -> f64 {
    match v {
        JsValue::Number(n) => *n,
        JsValue::Null => f64::NAN,
        other => panic!("expected a number, got {other}"),
    }
}

/// A number argument as 0.5's checks see it: anything that is not a number fails them,
/// like NaN does.
pub fn any_num(v: &JsValue) -> f64 {
    match v {
        JsValue::Number(n) => *n,
        _ => f64::NAN,
    }
}

/// The `ttl` of an options argument.
pub fn ttl_option(o: Option<&JsValue>) -> Option<f64> {
    o.and_then(|o| get(o, "ttl")).map(num)
}

/// The `ttl` of an options argument as 0.5 checks it: a TTL that is not a number fails.
pub fn any_ttl(o: Option<&JsValue>) -> Option<f64> {
    o.and_then(|o| get(o, "ttl")).map(any_num)
}

pub fn flag(o: Option<&JsValue>, key: &str) -> bool {
    matches!(o.and_then(|o| get(o, key)), Some(JsValue::Bool(true)))
}

/// The options object of an operation (its first argument), `{}` when there is none.
fn opts(args: &[JsValue]) -> Value {
    args.first()
        .map_or(Value::Object(Vec::new()), |o| Value::from_wire(o.clone()))
}

/// An array of string arguments.
fn strings(v: &JsValue) -> Vec<String> {
    arr(Some(v)).iter().map(|k| s(k).to_string()).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn n(x: impl Into<f64>) -> Value {
    Value::Number(x.into())
}

/// Calls the Core operation `op` with wire-form `args`.
pub async fn call<S: Storage>(
    core: &Core<S>,
    op: &str,
    args: &[JsValue],
    sweep_batch: usize,
) -> Result<Value, CoreError> {
    let key = || s(&args[0]);
    Ok(match op {
        "get" => core.get(key()).await?.unwrap_or(Value::Undefined),
        "exists" => Value::Bool(core.exists(key()).await?),
        "set" => {
            let o = args.get(2);
            let options = SetOptions {
                ttl: o.and_then(|o| get(o, "ttl")).map(num),
                nx: flag(o, "nx"),
                xx: flag(o, "xx"),
                keep_ttl: flag(o, "keepTtl"),
                get: flag(o, "get"),
            };
            core.set(key(), &Value::from_wire(args[1].clone()), &options)
                .await?
        }
        "del" | "unlink" => {
            let r#type = args
                .get(1)
                .and_then(|o| get(o, "type"))
                .map(|t| s(t).to_string());
            let options = DelOptions { r#type };
            n(if op == "unlink" {
                core.unlink(key(), &options).await?
            } else {
                core.del(key(), &options).await?
            })
        }
        "ttl" => n(core.ttl(key()).await? as f64),
        "pttl" => n(core.pttl(key()).await? as f64),
        "expire" => Value::Bool(core.expire(key(), num(&args[1])).await?),
        "pexpire" => Value::Bool(core.pexpire(key(), num(&args[1])).await?),
        "expireat" => Value::Bool(core.expireat(key(), num(&args[1])).await?),
        "persist" => Value::Bool(core.persist(key()).await?),
        "setnx" => n(core
            .setnx(
                key(),
                &Value::from_wire(args[1].clone()),
                ttl_option(args.get(2)),
            )
            .await?),
        "getset" => {
            core.getset(
                key(),
                &Value::from_wire(args[1].clone()),
                ttl_option(args.get(2)),
            )
            .await?
        }
        "append" => n(core
            .append(key(), &Value::from_wire(args[1].clone()))
            .await? as f64),
        "strlen" => n(core.strlen(key()).await? as f64),
        "incr" => n(core.incr(key(), args.get(1).map_or(1.0, any_num)).await?),
        "incrby" => n(core.incrby(key(), any_num(&args[1])).await?),
        "decr" => n(core.decr(key(), args.get(1).map_or(1.0, any_num)).await?),
        "decrby" => n(core.decrby(key(), any_num(&args[1])).await?),
        "type" => Value::String(core.key_type(key()).await?.into()),
        "rename" => {
            core.rename(key(), s(&args[1])).await?;
            Value::Undefined
        }
        "renamenx" => Value::Bool(core.renamenx(key(), s(&args[1])).await?),
        "keys" => Value::Array(
            core.keys(args.first().map_or("*", s))
                .await?
                .into_iter()
                .map(Value::String)
                .collect(),
        ),
        "randomkey" => core
            .randomkey()
            .await?
            .map_or(Value::Undefined, Value::String),
        "dbsize" => n(core.dbsize().await? as f64),
        "stats" => core.stats().await?,
        "flush" => {
            core.flush().await?;
            Value::Undefined
        }
        "flushall" => {
            core.flushall().await?;
            Value::Undefined
        }
        "sweep" => {
            core.sweep_expired(sweep_batch).await?;
            Value::Undefined
        }
        "records" => Value::Array(
            core.storage()
                .inner()
                .iter(&KeyRange::all(), Direction::Forward, None, None)?
                .into_iter()
                .map(|(k, _)| Value::String(String::from_utf8_lossy(&k).into_owned()))
                .collect(),
        ),
        "scan" => core
            .scan(&ScanOptions::from_value(&opts(args)))
            .await?
            .to_value(),
        "streamScan" => Value::Array(
            core.stream_scan(ScanOptions::stream_from_value(&opts(args)))
                .collect()
                .await?
                .iter()
                .map(ScanEntry::to_value)
                .collect(),
        ),
        "scanKeys" => core
            .scan_keys(&ScanKeysOptions::from_value(&opts(args))?)
            .await?
            .to_value(),
        "getAllKeys" => Value::Array(
            core.get_all_keys()
                .await?
                .iter()
                .map(ScanEntry::to_value)
                .collect(),
        ),
        "getAllKeysPage" => core
            .get_all_keys_page(&KeyPageOptions::from_value(&opts(args))?)
            .await?
            .to_value(),
        "mget" => Value::Array(
            core.mget(&strings(&args[0]))
                .await?
                .into_iter()
                .map(|v| v.unwrap_or(Value::Undefined))
                .collect(),
        ),
        "mset" => n(core
            .mset(&MSetEntry::list_from_value(
                &Value::from_wire(args[0].clone()),
                false,
            )?)
            .await?),
        "msetnx" => n(core
            .msetnx(&MSetEntry::list_from_value(
                &Value::from_wire(args[0].clone()),
                true,
            )?)
            .await?),
        "mdelete" => n(core.mdelete(&strings(&args[0])).await?),
        "batch" => n(core
            .batch(&WriteOp::list_from_value(&Value::from_wire(
                args[0].clone(),
            ))?)
            .await?),
        "zrange" | "zrevrange" => {
            let (a, b, scored) = (
                any_num(&args[1]),
                any_num(&args[2]),
                flag(args.get(3), "withScores"),
            );
            Value::Array(if op == "zrange" {
                core.zrange(key(), a, b, scored).await?
            } else {
                core.zrevrange(key(), a, b, scored).await?
            })
        }
        "zrank" | "zrevrank" => {
            let member = s(&args[1]);
            let rank = if op == "zrank" {
                core.zrank(key(), member).await?
            } else {
                core.zrevrank(key(), member).await?
            };
            rank.map_or(Value::Undefined, |i| n(i as f64))
        }
        "zincrby" => n(core.zincrby(key(), s(&args[1]), any_num(&args[2])).await?),
        "zcount" | "zremrangebyscore" | "zrangebyscore" | "zrevrangebyscore" => {
            let a = Value::from_wire(args[1].clone());
            let b = Value::from_wire(args[2].clone());
            let opts = args.get(3);
            let options = ssdb_core::zset::ZRangeOptions {
                with_scores: flag(opts, "withScores"),
                offset: opts.and_then(|o| get(o, "offset")).map(any_num),
                count: opts.and_then(|o| get(o, "count")).map(any_num),
            };
            match op {
                "zcount" => n(core.zcount(key(), &a, &b).await? as f64),
                "zremrangebyscore" => n(core.zremrangebyscore(key(), &a, &b).await? as f64),
                "zrangebyscore" => Value::Array(core.zrangebyscore(key(), &a, &b, options).await?),
                _ => Value::Array(core.zrevrangebyscore(key(), &a, &b, options).await?),
            }
        }
        "lpush" | "rpush" => {
            let Value::Array(values) = Value::from_wire(args[1].clone()) else {
                panic!("expected list arguments")
            };
            let len = if op == "lpush" {
                core.lpush(key(), &values).await?
            } else {
                core.rpush(key(), &values).await?
            };
            n(len as f64)
        }
        "lpop" => core.lpop(key()).await?.unwrap_or(Value::Undefined),
        "rpop" => core.rpop(key()).await?.unwrap_or(Value::Undefined),
        "llen" => n(core.llen(key()).await? as f64),
        "lindex" => core
            .lindex(key(), any_num(&args[1]))
            .await?
            .unwrap_or(Value::Undefined),
        "lrange" => Value::Array(
            core.lrange(key(), any_num(&args[1]), any_num(&args[2]))
                .await?,
        ),
        "sadd" | "srem" => {
            let Value::Array(values) = Value::from_wire(args[1].clone()) else {
                panic!("expected set arguments")
            };
            let count = if op == "sadd" {
                core.sadd(key(), &values).await?
            } else {
                core.srem(key(), &values).await?
            };
            n(count as f64)
        }
        "smembers" => Value::Array(core.smembers(key()).await?),
        "sismember" => Value::Bool(
            core.sismember(key(), &Value::from_wire(args[1].clone()))
                .await?,
        ),
        "scard" => n(core.scard(key()).await? as f64),
        "setbit" => n(core
            .setbit(key(), any_num(&args[1]), any_num(&args[2]))
            .await?),
        "getbit" => n(core.getbit(key(), any_num(&args[1])).await?),
        "bitcount" => n(core.bitcount(key()).await? as f64),
        "bitop" => n(core.bitop(key(), s(&args[1]), &strings(&args[2])).await? as f64),
        "bitfield" => {
            let operations: Vec<_> = arr(args.get(1))
                .iter()
                .map(|item| ssdb_core::bits::BitFieldOp {
                    operation: s(get(item, "operation").unwrap()),
                    offset: any_num(get(item, "offset").unwrap()),
                    value: get(item, "value")
                        .filter(|v| !matches!(v, JsValue::Null))
                        .map(any_num),
                })
                .collect();
            Value::Array(
                core.bitfield(key(), &operations)
                    .await?
                    .into_iter()
                    .map(n)
                    .collect(),
            )
        }
        "pfadd" => {
            let Value::Array(values) = Value::from_wire(args[1].clone()) else {
                panic!("expected array")
            };
            n(core.pfadd(key(), &values).await?)
        }
        "pfcount" => n(core.pfcount(&strings(&args[0])).await? as f64),
        "pfmerge" => n(core.pfmerge(key(), &strings(&args[1])).await? as f64),
        "geoadd" => n(core
            .geoadd(key(), &Value::from_wire(args[1].clone()))
            .await? as f64),
        "geodist" => core
            .geodist(key(), s(&args[1]), s(&args[2]), args.get(3).map_or("m", s))
            .await?
            .map_or(Value::Undefined, Value::Number),
        "geosearch" => Value::Array(
            core.geosearch(
                key(),
                any_num(&args[1]),
                any_num(&args[2]),
                any_num(&args[3]),
                args.get(4).map_or("m", s),
            )
            .await?,
        ),
        "xadd" => Value::String(
            core.xadd(
                key(),
                &Value::from_wire(args[1].clone()),
                &args
                    .get(2)
                    .map_or(Value::Undefined, |v| Value::from_wire(v.clone())),
            )
            .await?,
        ),
        "xrange" => Value::Array(
            core.xrange(
                key(),
                &args
                    .get(1)
                    .map_or(Value::String("-".into()), |v| Value::from_wire(v.clone())),
                &args
                    .get(2)
                    .map_or(Value::String("+".into()), |v| Value::from_wire(v.clone())),
                args.get(3).map(any_num),
            )
            .await?,
        ),
        "xread" => {
            let Value::Object(streams) = Value::from_wire(args[0].clone()) else {
                panic!("expected stream map")
            };
            Value::Array(core.xread(&streams, args.get(1).map(any_num)).await?)
        }
        "jsonset" => Value::Bool(
            core.jsonset(
                key(),
                &Value::from_wire(args[1].clone()),
                &args
                    .get(2)
                    .map_or(Value::Undefined, |v| Value::from_wire(v.clone())),
            )
            .await?,
        ),
        "jsonget" => core
            .jsonget(
                key(),
                &args
                    .get(1)
                    .map_or(Value::Undefined, |v| Value::from_wire(v.clone())),
            )
            .await?
            .unwrap_or(Value::Undefined),
        "jsondel" => n(core
            .jsondel(
                key(),
                &args
                    .get(1)
                    .map_or(Value::Undefined, |v| Value::from_wire(v.clone())),
            )
            .await?),
        "atomic" => core.atomic(&Value::from_wire(args[0].clone())).await?,
        "rateLimit" => {
            core.rate_limit(key(), &Value::from_wire(args[1].clone()))
                .await?
        }
        "rateLimitActivity" => core.rate_limit_activity(args.first().map(|v| num(v) as usize)),
        "cas" => Value::Bool(
            core.cas(
                key(),
                &Value::from_wire(args[1].clone()),
                &Value::from_wire(args[2].clone()),
                any_ttl(args.get(3)),
            )
            .await?,
        ),
        "zset" => n(core
            .zset(key(), s(&args[1]), any_num(&args[2]), any_ttl(args.get(3)))
            .await?),
        "zget" => core
            .zget(key(), s(&args[1]))
            .await?
            .unwrap_or(Value::Undefined),
        "zscore" => core
            .zscore(key(), s(&args[1]))
            .await?
            .map_or(Value::Undefined, Value::Number),
        "zdel" => n(core.zdel(key(), s(&args[1])).await?),
        "zrem" => n(core.zrem(key(), s(&args[1])).await?),
        "zcard" => n(core.zcard(key()).await? as f64),
        "hset" => n(core
            .hset(
                key(),
                s(&args[1]),
                &Value::from_wire(args[2].clone()),
                any_ttl(args.get(3)),
            )
            .await?),
        "hget" => core
            .hget(key(), s(&args[1]))
            .await?
            .unwrap_or(Value::Undefined),
        "hdel" => n(core.hdel(key(), s(&args[1])).await?),
        "hgetall" => Value::Object(core.hgetall(key()).await?),
        "hmget" => Value::Array(
            core.hmget(
                key(),
                &hmget_fields_from_value(&Value::from_wire(args[1].clone()))?,
            )
            .await?
            .into_iter()
            .map(|v| v.unwrap_or(Value::Undefined))
            .collect(),
        ),
        "hmset" => {
            let values = hmset_values_from_value(&Value::from_wire(args[1].clone()))?;
            n(core.hmset(key(), &values, any_ttl(args.get(2))).await?)
        }
        "hexists" => Value::Bool(core.hexists(key(), s(&args[1])).await?),
        "hlen" => n(core.hlen(key()).await? as f64),
        "hkeys" => Value::Array(
            core.hkeys(key())
                .await?
                .into_iter()
                .map(Value::String)
                .collect(),
        ),
        "hvals" => Value::Array(core.hvals(key()).await?),
        "hincrby" => n(core.hincrby(key(), s(&args[1]), any_num(&args[2])).await?),
        other => panic!("no such op {other}"),
    })
}

/// Runs the golden script `text` and asserts Node's results and records.
pub async fn run_golden(text: &str) {
    let golden = js_json::parse(text).unwrap();
    let steps = arr(get(&golden, "steps"));
    let results = arr(get(&golden, "results"));
    let sweep_batch = match get(&golden, "ttlOptions").and_then(|o| get(o, "cleanupBatchSize")) {
        Some(JsValue::Number(n)) => *n as usize,
        _ => ssdb_core::core::DEFAULT_SWEEP_BATCH,
    };
    assert_eq!(steps.len(), results.len());
    let clock = Arc::new(AtomicU64::new(1_700_000_000_000));
    if let Some(JsValue::Number(t)) = get(&steps[0], "clock") {
        clock.store(*t as u64, Ordering::SeqCst);
    }
    let c = Arc::clone(&clock);
    let core = Core::open(
        MemStorage::new(),
        CoreOptions {
            clock: Arc::new(move || c.load(Ordering::SeqCst)),
            ..CoreOptions::default()
        },
    )
    .await
    .unwrap();

    let mut failures = Vec::new();
    for (i, (step, want)) in steps.iter().zip(results).enumerate() {
        if let Some(JsValue::Number(t)) = get(step, "clock") {
            clock.store(*t as u64, Ordering::SeqCst);
            continue;
        }
        let op = s(get(step, "op").unwrap());
        let args = arr(get(step, "args"));
        let got = match call(&core, op, args, sweep_batch).await {
            Ok(v) => JsValue::String(js_json::stringify(&v.to_wire())),
            Err(e) => {
                let mut o = JsObject::new();
                o.insert(
                    "error",
                    JsValue::String(format!("{}: {}", e.name(), e.message())),
                );
                JsValue::Object(o)
            }
        };
        if &got != want {
            failures.push(format!(
                "step {i} {op} {}: Node {want} Rust {got}",
                JsValue::Array(args.to_vec())
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} results differ:\n{}",
        failures.len(),
        failures.join("\n")
    );

    let records: Vec<String> = core
        .storage()
        .inner()
        .iter(&KeyRange::all(), Direction::Forward, None, None)
        .unwrap()
        .into_iter()
        .map(|(k, v)| format!("{}\t{}", hex(&k), hex(&v)))
        .collect();
    let want: Vec<String> = arr(get(&golden, "records"))
        .iter()
        .map(|r| s(r).to_string())
        .collect();
    assert!(
        records == want,
        "records differ:\nNode {want:#?}\nRust {records:#?}"
    );
}
