//! Checked dynamic operation arguments shared by the server transports.
use crate::core::{Core, CoreError, DelOptions, SetOptions};
use crate::hash::{hmget_fields_from_value, hmset_values_from_value};
use crate::multi::{MSetEntry, WriteOp};
use crate::scan::{KeyPageOptions, ScanEntry, ScanKeysOptions, ScanOptions};
use crate::value::Value;
use ssdb_storage::Storage;
fn invalid(msg: &str) -> CoreError {
    CoreError::Type(msg.into())
}
fn required(args: &[Value], i: usize) -> Result<&Value, CoreError> {
    args.get(i)
        .ok_or_else(|| invalid("Missing operation argument"))
}
fn get<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(o) => o.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}
fn string(v: &Value) -> Result<&str, CoreError> {
    match v {
        Value::String(s) => Ok(s),
        _ => Err(invalid("Expected a string")),
    }
}
fn array(v: &Value) -> Result<&[Value], CoreError> {
    match v {
        Value::Array(a) => Ok(a),
        _ => Err(invalid("Expected an array")),
    }
}
fn any_num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        _ => f64::NAN,
    }
}
fn num(v: &Value) -> f64 {
    any_num(v)
}
fn ttl_option(o: Option<&Value>) -> Option<f64> {
    o.and_then(|o| get(o, "ttl")).map(num)
}
fn any_ttl(o: Option<&Value>) -> Option<f64> {
    ttl_option(o)
}
fn flag(o: Option<&Value>, key: &str) -> bool {
    matches!(o.and_then(|o| get(o, key)), Some(Value::Bool(true)))
}
fn opts(args: &[Value]) -> Value {
    args.first().cloned().unwrap_or(Value::Object(vec![]))
}
fn strings(v: &Value) -> Result<Vec<String>, CoreError> {
    array(v)?
        .iter()
        .map(|k| string(k).map(str::to_owned))
        .collect()
}
fn n(x: impl Into<f64>) -> Value {
    Value::Number(x.into())
}
/// Calls the Core operation `op` with wire-form `args`.
pub async fn dispatch<S: Storage>(
    core: &Core<S>,
    op: &str,
    args: &[Value],
) -> Result<Value, CoreError> {
    // Boxed: the operation future is large, and callers nest it in task-local scopes.
    core.with_native_events(op, args, Box::pin(run(core, op, args)))
        .await
}

async fn run<S: Storage>(core: &Core<S>, op: &str, args: &[Value]) -> Result<Value, CoreError> {
    let key = || string(required(args, 0)?);
    Ok(match op {
        "get" => core.get(key()?).await?.unwrap_or(Value::Undefined),
        "exists" => Value::Bool(core.exists(key()?).await?),
        "set" => {
            let o = args.get(2);
            let options = SetOptions {
                ttl: o.and_then(|o| get(o, "ttl")).map(num),
                nx: flag(o, "nx"),
                xx: flag(o, "xx"),
                keep_ttl: flag(o, "keepTtl"),
                get: flag(o, "get"),
            };
            core.set(key()?, &required(args, 1)?.clone(), &options)
                .await?
        }
        "del" | "unlink" => {
            let r#type = args
                .get(1)
                .and_then(|o| get(o, "type"))
                .map(|t| string(t).map(str::to_owned))
                .transpose()?;
            let options = DelOptions { r#type };
            n(if op == "unlink" {
                core.unlink(key()?, &options).await?
            } else {
                core.del(key()?, &options).await?
            })
        }
        "ttl" => n(core.ttl(key()?).await? as f64),
        "pttl" => n(core.pttl(key()?).await? as f64),
        "expire" => Value::Bool(core.expire(key()?, num(required(args, 1)?)).await?),
        "pexpire" => Value::Bool(core.pexpire(key()?, num(required(args, 1)?)).await?),
        "expireat" => Value::Bool(core.expireat(key()?, num(required(args, 1)?)).await?),
        "persist" => Value::Bool(core.persist(key()?).await?),
        "setnx" => n(core
            .setnx(key()?, &required(args, 1)?.clone(), ttl_option(args.get(2)))
            .await?),
        "getset" => {
            core.getset(key()?, &required(args, 1)?.clone(), ttl_option(args.get(2)))
                .await?
        }
        "append" => n(core.append(key()?, &required(args, 1)?.clone()).await? as f64),
        "strlen" => n(core.strlen(key()?).await? as f64),
        "incr" => n(core.incr(key()?, args.get(1).map_or(1.0, any_num)).await?),
        "incrby" => n(core.incrby(key()?, any_num(required(args, 1)?)).await?),
        "decr" => n(core.decr(key()?, args.get(1).map_or(1.0, any_num)).await?),
        "decrby" => n(core.decrby(key()?, any_num(required(args, 1)?)).await?),
        "type" => Value::String(core.key_type(key()?).await?.into()),
        "rename" => {
            core.rename(key()?, string(required(args, 1)?)?).await?;
            Value::Undefined
        }
        "renamenx" => Value::Bool(core.renamenx(key()?, string(required(args, 1)?)?).await?),
        "keys" => Value::Array(
            core.keys(args.first().map(string).transpose()?.unwrap_or("*"))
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
            core.mget(&strings(required(args, 0)?)?)
                .await?
                .into_iter()
                .map(|v| v.unwrap_or(Value::Undefined))
                .collect(),
        ),
        "mset" => n(core
            .mset(&MSetEntry::list_from_value(
                &required(args, 0)?.clone(),
                false,
            )?)
            .await?),
        "msetnx" => n(core
            .msetnx(&MSetEntry::list_from_value(
                &required(args, 0)?.clone(),
                true,
            )?)
            .await?),
        "mdelete" => n(core.mdelete(&strings(required(args, 0)?)?).await?),
        "batch" => n(core
            .batch(&WriteOp::list_from_value(&required(args, 0)?.clone())?)
            .await?),
        "zrange" | "zrevrange" => {
            let (a, b, scored) = (
                any_num(required(args, 1)?),
                any_num(required(args, 2)?),
                flag(args.get(3), "withScores"),
            );
            Value::Array(if op == "zrange" {
                core.zrange(key()?, a, b, scored).await?
            } else {
                core.zrevrange(key()?, a, b, scored).await?
            })
        }
        "zrank" | "zrevrank" => {
            let member = string(required(args, 1)?)?;
            let rank = if op == "zrank" {
                core.zrank(key()?, member).await?
            } else {
                core.zrevrank(key()?, member).await?
            };
            rank.map_or(Value::Undefined, |i| n(i as f64))
        }
        "zincrby" => n(core
            .zincrby(
                key()?,
                string(required(args, 1)?)?,
                any_num(required(args, 2)?),
            )
            .await?),
        "zcount" | "zremrangebyscore" | "zrangebyscore" | "zrevrangebyscore" => {
            let a = required(args, 1)?.clone();
            let b = required(args, 2)?.clone();
            let opts = args.get(3);
            let options = crate::zset::ZRangeOptions {
                with_scores: flag(opts, "withScores"),
                offset: opts.and_then(|o| get(o, "offset")).map(any_num),
                count: opts.and_then(|o| get(o, "count")).map(any_num),
            };
            match op {
                "zcount" => n(core.zcount(key()?, &a, &b).await? as f64),
                "zremrangebyscore" => n(core.zremrangebyscore(key()?, &a, &b).await? as f64),
                "zrangebyscore" => Value::Array(core.zrangebyscore(key()?, &a, &b, options).await?),
                _ => Value::Array(core.zrevrangebyscore(key()?, &a, &b, options).await?),
            }
        }
        "lpush" | "rpush" => {
            let Value::Array(values) = required(args, 1)?.clone() else {
                return Err(invalid("Expected list arguments"));
            };
            let len = if op == "lpush" {
                core.lpush(key()?, &values).await?
            } else {
                core.rpush(key()?, &values).await?
            };
            n(len as f64)
        }
        "lpop" => core.lpop(key()?).await?.unwrap_or(Value::Undefined),
        "rpop" => core.rpop(key()?).await?.unwrap_or(Value::Undefined),
        "llen" => n(core.llen(key()?).await? as f64),
        "lindex" => core
            .lindex(key()?, any_num(required(args, 1)?))
            .await?
            .unwrap_or(Value::Undefined),
        "lrange" => Value::Array(
            core.lrange(
                key()?,
                any_num(required(args, 1)?),
                any_num(required(args, 2)?),
            )
            .await?,
        ),
        "sadd" | "srem" => {
            let Value::Array(values) = required(args, 1)?.clone() else {
                return Err(invalid("Expected set arguments"));
            };
            let count = if op == "sadd" {
                core.sadd(key()?, &values).await?
            } else {
                core.srem(key()?, &values).await?
            };
            n(count as f64)
        }
        "smembers" => Value::Array(core.smembers(key()?).await?),
        "sismember" => Value::Bool(core.sismember(key()?, &required(args, 1)?.clone()).await?),
        "scard" => n(core.scard(key()?).await? as f64),
        "setbit" => n(core
            .setbit(
                key()?,
                any_num(required(args, 1)?),
                any_num(required(args, 2)?),
            )
            .await?),
        "getbit" => n(core.getbit(key()?, any_num(required(args, 1)?)).await?),
        "bitcount" => n(core.bitcount(key()?).await? as f64),
        "bitop" => n(core
            .bitop(
                key()?,
                string(required(args, 1)?)?,
                &strings(required(args, 2)?)?,
            )
            .await? as f64),
        "bitfield" => {
            let operations: Vec<_> = array(required(args, 1)?)?
                .iter()
                .map(|item| {
                    Ok(crate::bits::BitFieldOp {
                        operation: string(
                            get(item, "operation")
                                .ok_or_else(|| invalid("Missing bitfield operation"))?,
                        )?,
                        offset: any_num(get(item, "offset").unwrap_or(&Value::Undefined)),
                        value: get(item, "value")
                            .filter(|v| !matches!(v, Value::Null))
                            .map(any_num),
                    })
                })
                .collect::<Result<Vec<_>, CoreError>>()?;
            Value::Array(
                core.bitfield(key()?, &operations)
                    .await?
                    .into_iter()
                    .map(n)
                    .collect(),
            )
        }
        "pfadd" => {
            let Value::Array(values) = required(args, 1)?.clone() else {
                return Err(invalid("Expected an array"));
            };
            n(core.pfadd(key()?, &values).await?)
        }
        "pfcount" => n(core.pfcount(&strings(required(args, 0)?)?).await? as f64),
        "pfmerge" => n(core.pfmerge(key()?, &strings(required(args, 1)?)?).await? as f64),
        "geoadd" => n(core.geoadd(key()?, &required(args, 1)?.clone()).await? as f64),
        "geodist" => core
            .geodist(
                key()?,
                string(required(args, 1)?)?,
                string(required(args, 2)?)?,
                args.get(3).map(string).transpose()?.unwrap_or("m"),
            )
            .await?
            .map_or(Value::Undefined, Value::Number),
        "geosearch" => Value::Array(
            core.geosearch(
                key()?,
                any_num(required(args, 1)?),
                any_num(required(args, 2)?),
                any_num(required(args, 3)?),
                args.get(4).map(string).transpose()?.unwrap_or("m"),
            )
            .await?,
        ),
        "xadd" => Value::String(
            core.xadd(
                key()?,
                &required(args, 1)?.clone(),
                &args.get(2).map_or(Value::Undefined, Clone::clone),
            )
            .await?,
        ),
        "xrange" => Value::Array(
            core.xrange(
                key()?,
                &args
                    .get(1)
                    .filter(|v| **v != Value::Undefined)
                    .map_or(Value::String("-".into()), Clone::clone),
                &args
                    .get(2)
                    .filter(|v| **v != Value::Undefined)
                    .map_or(Value::String("+".into()), Clone::clone),
                args.get(3).map(any_num),
            )
            .await?,
        ),
        "xread" => {
            let Value::Object(streams) = required(args, 0)?.clone() else {
                return Err(invalid("Expected stream map"));
            };
            Value::Array(core.xread(&streams, args.get(1).map(any_num)).await?)
        }
        "jsonset" => Value::Bool(
            core.jsonset(
                key()?,
                &required(args, 1)?.clone(),
                &args.get(2).map_or(Value::Undefined, Clone::clone),
            )
            .await?,
        ),
        "jsonget" => core
            .jsonget(key()?, &args.get(1).map_or(Value::Undefined, Clone::clone))
            .await?
            .unwrap_or(Value::Undefined),
        "jsondel" => n(core
            .jsondel(key()?, &args.get(1).map_or(Value::Undefined, Clone::clone))
            .await?),
        "atomic" => core.atomic(&required(args, 0)?.clone()).await?,
        "rateLimit" => core.rate_limit(key()?, &required(args, 1)?.clone()).await?,
        "cas" => Value::Bool(
            core.cas(
                key()?,
                &required(args, 1)?.clone(),
                &required(args, 2)?.clone(),
                any_ttl(args.get(3)),
            )
            .await?,
        ),
        "zset" => n(core
            .zset(
                key()?,
                string(required(args, 1)?)?,
                any_num(required(args, 2)?),
                any_ttl(args.get(3)),
            )
            .await?),
        "zget" => core
            .zget(key()?, string(required(args, 1)?)?)
            .await?
            .unwrap_or(Value::Undefined),
        "zscore" => core
            .zscore(key()?, string(required(args, 1)?)?)
            .await?
            .map_or(Value::Undefined, Value::Number),
        "zdel" => n(core.zdel(key()?, string(required(args, 1)?)?).await?),
        "zrem" => n(core.zrem(key()?, string(required(args, 1)?)?).await?),
        "zcard" => n(core.zcard(key()?).await? as f64),
        "hset" => n(core
            .hset(
                key()?,
                string(required(args, 1)?)?,
                &required(args, 2)?.clone(),
                any_ttl(args.get(3)),
            )
            .await?),
        "hget" => core
            .hget(key()?, string(required(args, 1)?)?)
            .await?
            .unwrap_or(Value::Undefined),
        "hdel" => n(core.hdel(key()?, string(required(args, 1)?)?).await?),
        "hgetall" => Value::Object(core.hgetall(key()?).await?),
        "hmget" => Value::Array(
            core.hmget(
                key()?,
                &hmget_fields_from_value(&required(args, 1)?.clone())?,
            )
            .await?
            .into_iter()
            .map(|v| v.unwrap_or(Value::Undefined))
            .collect(),
        ),
        "hmset" => {
            let values = hmset_values_from_value(&required(args, 1)?.clone())?;
            n(core.hmset(key()?, &values, any_ttl(args.get(2))).await?)
        }
        "hexists" => Value::Bool(core.hexists(key()?, string(required(args, 1)?)?).await?),
        "hlen" => n(core.hlen(key()?).await? as f64),
        "hkeys" => Value::Array(
            core.hkeys(key()?)
                .await?
                .into_iter()
                .map(Value::String)
                .collect(),
        ),
        "hvals" => Value::Array(core.hvals(key()?).await?),
        "hincrby" => n(core
            .hincrby(
                key()?,
                string(required(args, 1)?)?,
                any_num(required(args, 2)?),
            )
            .await?),
        other => return Err(invalid(&format!("Unknown operation: {other}"))),
    })
}
