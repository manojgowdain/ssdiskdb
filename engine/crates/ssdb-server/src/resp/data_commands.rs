//! Redis command translations using the same engine as HTTP and gRPC.
use super::*;
use ssdb_core::core::CoreError;
type Result<T> = std::result::Result<T, CoreError>;
fn invalid(msg: impl Into<String>) -> CoreError {
    CoreError::Type(msg.into())
}
fn string(b: &[u8]) -> Result<String> {
    String::from_utf8(b.to_vec()).map_err(|_| invalid("key and field names must be UTF-8"))
}
fn arg(b: &[u8]) -> Value {
    match std::str::from_utf8(b) {
        Ok(s) => Value::String(s.into()),
        Err(_) => Value::Bytes(b.to_vec()),
    }
}
fn bytes(v: &Value) -> Vec<u8> {
    match v {
        Value::Bytes(b) => b.clone(),
        Value::String(s) => s.as_bytes().to_vec(),
        Value::Utf16(s) => String::from_utf16_lossy(s).into_bytes(),
        Value::Undefined | Value::Null => vec![],
        _ => v.to_storage_json().into_bytes(),
    }
}
fn bulk(v: Value) -> Reply {
    match v {
        Value::Undefined | Value::Null => Reply::Bulk(None),
        _ => Reply::bulk(bytes(&v)),
    }
}
fn integer(v: Value) -> Reply {
    Reply::Integer(match v {
        Value::Number(n) => n as i64,
        Value::Bool(b) => i64::from(b),
        _ => 0,
    })
}
fn int(b: &[u8]) -> Result<i64> {
    string(b)?
        .parse::<i64>()
        .ok()
        .filter(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
        .ok_or_else(|| invalid("value is not an integer or out of range"))
}
fn float(b: &[u8]) -> Result<f64> {
    string(b)?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .ok_or_else(|| invalid("value is not a valid float"))
}
fn number(n: i64) -> Value {
    Value::Number(n as f64)
}
fn arr(v: Value) -> Vec<Value> {
    if let Value::Array(items) = v {
        items
    } else {
        vec![]
    }
}
fn array(v: Value) -> Reply {
    Reply::Array(arr(v).into_iter().map(bulk).collect())
}
fn map(v: Value) -> Reply {
    Reply::Map(if let Value::Object(fields) = v {
        fields
            .into_iter()
            .map(|(k, v)| (Reply::bulk(k), bulk(v)))
            .collect()
    } else {
        vec![]
    })
}
fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}
fn upper(b: &[u8]) -> String {
    String::from_utf8_lossy(b).to_uppercase()
}
fn integer_value(v: Value) -> i64 {
    match integer(v) {
        Reply::Integer(n) => n,
        _ => 0,
    }
}
fn range(len: usize, start: i64, end: i64) -> std::ops::Range<usize> {
    let len = len as i64;
    let from = if start < 0 { len + start } else { start }.clamp(0, len) as usize;
    let to = if end < 0 { len + end } else { end }
        .saturating_add(1)
        .clamp(from as i64, len) as usize;
    from..to
}
impl Server {
    pub(super) async fn data_command(
        &self,
        ctx: &mut Context,
        name: &str,
        args: &[Vec<u8>],
    ) -> Result<Reply> {
        let n = args.len();
        let bad = || {
            invalid(format!(
                "wrong number of arguments for '{}' command",
                name.to_lowercase()
            ))
        };
        let key = |i: usize| -> Result<Value> {
            Ok(Value::String(string(args.get(i).ok_or_else(bad)?)?))
        };
        let val = |i: usize| -> Result<Value> { Ok(arg(args.get(i).ok_or_else(bad)?)) };
        let num = |i: usize| -> Result<Value> { Ok(number(int(args.get(i).ok_or_else(bad)?)?)) };
        let ctx: &Context = ctx;
        let call = |op: &str, a: Vec<Value>| {
            let op = op.to_owned();
            async move { self.data(ctx, &op, a).await }
        };
        let lower = name.to_lowercase();
        let result = match name {
            "GET" | "RANDOMKEY" if n == usize::from(name == "GET") => {
                bulk(call(&lower, if n == 1 { vec![key(0)?] } else { vec![] }).await?)
            }
            "SET" if n >= 2 => {
                let (mut opts, mut at, mut expiration, mut condition, mut keep, mut get) =
                    (vec![], 2, false, false, false, false);
                while at < n {
                    let flag = upper(&args[at]);
                    at += 1;
                    match flag.as_str() {
                        "NX" | "XX" if !condition => {
                            condition = true;
                            opts.push((if flag == "NX" { "nx" } else { "xx" }, Value::Bool(true)));
                        }
                        "GET" => {
                            get = true;
                            opts.push(("get", Value::Bool(true)));
                        }
                        "KEEPTTL" if !expiration => {
                            keep = true;
                            opts.push(("keepTtl", Value::Bool(true)));
                        }
                        "EX" | "PX" | "EXAT" | "PXAT" if !expiration && !keep && at < n => {
                            let amount = int(&args[at])?;
                            at += 1;
                            if amount <= 0 {
                                return Err(invalid("invalid expire time in 'set' command"));
                            }
                            let ms = amount
                                .checked_mul(if flag.starts_with("EX") { 1000 } else { 1 })
                                .ok_or_else(|| invalid("invalid expire time in 'set' command"))?;
                            let ttl = if flag.ends_with("AT") {
                                (ms - self.core.now() as i64).max(1)
                            } else {
                                ms
                            };
                            opts.push(("ttl", number(ttl)));
                            expiration = true;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                let v = call("set", vec![key(0)?, val(1)?, object(opts)]).await?;
                if get {
                    bulk(v)
                } else if v == Value::Number(0.) {
                    Reply::Bulk(None)
                } else {
                    Reply::ok()
                }
            }
            "SETEX" | "PSETEX" if n == 3 => {
                let amount = int(&args[1])?;
                if amount <= 0 {
                    return Err(invalid(format!(
                        "invalid expire time in '{}' command",
                        lower
                    )));
                }
                let ttl = amount
                    .checked_mul(if name == "SETEX" { 1000 } else { 1 })
                    .ok_or_else(|| invalid("invalid expire time"))?;
                call(
                    "set",
                    vec![key(0)?, val(2)?, object(vec![("ttl", number(ttl))])],
                )
                .await?;
                Reply::ok()
            }
            "SETNX" | "GETSET" if n == 2 => {
                let v = call(&lower, vec![key(0)?, val(1)?]).await?;
                if name == "SETNX" { integer(v) } else { bulk(v) }
            }
            "MGET" if n > 0 => array(
                call(
                    "mget",
                    vec![Value::Array((0..n).map(key).collect::<Result<Vec<_>>>()?)],
                )
                .await?,
            ),
            "MSET" | "MSETNX" if n > 0 && n % 2 == 0 => {
                let mut entries = Vec::new();
                for i in (0..n).step_by(2) {
                    entries.push(Value::Array(vec![key(i)?, val(i + 1)?]));
                }
                let r = call(&lower, vec![Value::Array(entries)]).await?;
                if name == "MSET" {
                    Reply::ok()
                } else {
                    integer(r)
                }
            }
            "DEL" | "UNLINK" | "EXISTS" | "TOUCH" if n > 0 => {
                let mut count = 0;
                for i in 0..n {
                    count += integer_value(
                        call(
                            if name == "TOUCH" { "exists" } else { &lower },
                            vec![key(i)?],
                        )
                        .await?,
                    );
                }
                Reply::Integer(count)
            }
            "TYPE" if n == 1 => match call("type", vec![key(0)?]).await? {
                Value::String(s) => Reply::Simple(s),
                _ => Reply::Simple("none".into()),
            },
            "RENAME" | "RENAMENX" if n == 2 => {
                let v = call(&lower, vec![key(0)?, key(1)?]).await?;
                if name == "RENAME" {
                    Reply::ok()
                } else {
                    integer(v)
                }
            }
            "KEYS" if n == 1 => array(call("keys", vec![key(0)?]).await?),
            "DBSIZE" if n == 0 => integer(call("dbsize", vec![]).await?),
            "FLUSHDB" | "FLUSHALL" if n <= 1 => {
                call("flush", vec![]).await?;
                Reply::ok()
            }
            "TTL" | "PTTL" | "EXPIRETIME" | "PEXPIRETIME" if n == 1 => {
                let t = integer_value(call("pttl", vec![key(0)?]).await?);
                Reply::Integer(if t < 0 {
                    t
                } else {
                    match name {
                        "TTL" => (t + 500) / 1000,
                        "EXPIRETIME" => (self.core.now() as i64 + t + 500) / 1000,
                        "PEXPIRETIME" => self.core.now() as i64 + t,
                        _ => t,
                    }
                })
            }
            "PERSIST" if n == 1 => integer(call("persist", vec![key(0)?]).await?),
            "EXPIRE" | "PEXPIRE" | "EXPIREAT" | "PEXPIREAT" if (2..=4).contains(&n) => {
                let amount = int(&args[1])?
                    .checked_mul(if name.starts_with('P') { 1 } else { 1000 })
                    .ok_or_else(|| invalid("invalid expire time"))?;
                let now = self.core.now() as i64;
                let at = if name.ends_with("AT") {
                    amount
                } else {
                    now.saturating_add(amount)
                };
                let flags = args[2..].iter().map(|b| upper(b)).collect::<Vec<_>>();
                if flags
                    .iter()
                    .any(|f| !matches!(f.as_str(), "NX" | "XX" | "GT" | "LT"))
                {
                    return Err(invalid("Unsupported expiry option"));
                }
                let contains = |s: &str| flags.iter().any(|f| f == s);
                if contains("NX") && flags.len() > 1 || contains("GT") && contains("LT") {
                    return Err(invalid("incompatible expiry options"));
                }
                if !flags.is_empty() {
                    let remaining = integer_value(call("pttl", vec![key(0)?]).await?);
                    let current = if remaining == -1 {
                        i64::MAX
                    } else {
                        now + remaining
                    };
                    if remaining == -2
                        || contains("NX") && remaining != -1
                        || contains("XX") && remaining == -1
                        || contains("GT") && at <= current
                        || contains("LT") && at >= current
                    {
                        return Ok(Reply::Integer(0));
                    }
                }
                integer(call("expireat", vec![key(0)?, number(at)]).await?)
            }
            "INCR" | "DECR" if n == 1 => integer(call(&lower, vec![key(0)?]).await?),
            "INCRBY" | "DECRBY" if n == 2 => integer(call(&lower, vec![key(0)?, num(1)?]).await?),
            "STRLEN" if n == 1 => {
                Reply::Integer(bytes(&call("get", vec![key(0)?]).await?).len() as i64)
            }
            "GETDEL" if n == 1 => {
                let old = call("get", vec![key(0)?]).await?;
                call("del", vec![key(0)?]).await?;
                bulk(old)
            }
            "GETEX" if (1..=3).contains(&n) => {
                let old = call("get", vec![key(0)?]).await?;
                if n == 2 && upper(&args[1]) == "PERSIST" {
                    call("persist", vec![key(0)?]).await?;
                } else if n != 1 {
                    if n != 3 {
                        return Err(invalid("syntax error"));
                    }
                    let flag = upper(&args[1]);
                    if !matches!(flag.as_str(), "EX" | "PX" | "EXAT" | "PXAT") {
                        return Err(invalid("syntax error"));
                    }
                    let amount = int(&args[2])?;
                    if amount <= 0 {
                        return Err(invalid("invalid expire time in 'getex' command"));
                    }
                    let ms = amount
                        .checked_mul(if flag.starts_with("EX") { 1000 } else { 1 })
                        .ok_or_else(|| invalid("invalid expire time"))?;
                    call(
                        "expireat",
                        vec![
                            key(0)?,
                            number(if flag.ends_with("AT") {
                                ms
                            } else {
                                self.core.now() as i64 + ms
                            }),
                        ],
                    )
                    .await?;
                }
                bulk(old)
            }
            "GETRANGE" if n == 3 => {
                let b = bytes(&call("get", vec![key(0)?]).await?);
                Reply::bulk(b[range(b.len(), int(&args[1])?, int(&args[2])?)].to_vec())
            }
            "APPEND" | "SETRANGE" if n == if name == "APPEND" { 2 } else { 3 } => {
                let mut b = bytes(&call("get", vec![key(0)?]).await?);
                let offset = if name == "APPEND" {
                    b.len()
                } else {
                    usize::try_from(int(&args[1])?)
                        .map_err(|_| invalid("offset is out of range"))?
                };
                let patch = &args[n - 1];
                let end = offset
                    .checked_add(patch.len())
                    .filter(|n| *n <= MAX_REQUEST)
                    .ok_or_else(|| invalid("offset is out of range"))?;
                if !patch.is_empty() {
                    b.resize(b.len().max(end), 0);
                    b[offset..end].copy_from_slice(patch);
                    call(
                        "set",
                        vec![
                            key(0)?,
                            arg(&b),
                            object(vec![("keepTtl", Value::Bool(true))]),
                        ],
                    )
                    .await?;
                }
                Reply::Integer(b.len() as i64)
            }
            "INCRBYFLOAT" if n == 2 => {
                let v = call("get", vec![key(0)?]).await?;
                let prior = if v == Value::Undefined {
                    0.
                } else {
                    float(&bytes(&v))?
                };
                let sum = prior + float(&args[1])?;
                if !sum.is_finite() {
                    return Err(invalid("increment would produce NaN or Infinity"));
                }
                let out = format!("{:.14e}", sum).parse::<f64>().unwrap().to_string();
                call(
                    "set",
                    vec![
                        key(0)?,
                        Value::String(out.clone()),
                        object(vec![("keepTtl", Value::Bool(true))]),
                    ],
                )
                .await?;
                Reply::bulk(out)
            }
            "GETBIT" | "SETBIT" if n == if name == "GETBIT" { 2 } else { 3 } => {
                let mut a = vec![key(0)?, num(1)?];
                if name == "SETBIT" {
                    if !matches!(args[2].as_slice(), b"0" | b"1") {
                        return Err(invalid("bit is not an integer or out of range"));
                    }
                    a.push(num(2)?);
                }
                integer(call(&lower, a).await?)
            }
            "BITCOUNT" if matches!(n, 1 | 3 | 4) => {
                let b = bytes(&call("get", vec![key(0)?]).await?);
                let total = if n == 1 {
                    b.iter().map(|n| n.count_ones() as i64).sum()
                } else if n == 4 && upper(&args[3]) == "BIT" {
                    range(b.len() * 8, int(&args[1])?, int(&args[2])?)
                        .map(|i| i64::from((b[i / 8] >> (7 - i % 8)) & 1))
                        .sum()
                } else {
                    if n == 4 && upper(&args[3]) != "BYTE" {
                        return Err(invalid("syntax error"));
                    }
                    b[range(b.len(), int(&args[1])?, int(&args[2])?)]
                        .iter()
                        .map(|n| n.count_ones() as i64)
                        .sum()
                };
                Reply::Integer(total)
            }
            "HGET" | "HSTRLEN" if n == 2 => {
                let v = call("hget", vec![key(0)?, key(1)?]).await?;
                if name == "HGET" {
                    bulk(v)
                } else {
                    Reply::Integer(bytes(&v).len() as i64)
                }
            }
            "HGETALL" if n == 1 => map(call("hgetall", vec![key(0)?]).await?),
            "HKEYS" | "HVALS" if n == 1 => array(call(&lower, vec![key(0)?]).await?),
            "HLEN" if n == 1 => integer(call("hlen", vec![key(0)?]).await?),
            "HEXISTS" if n == 2 => integer(call("hexists", vec![key(0)?, key(1)?]).await?),
            "HMGET" if n >= 2 => array(
                call(
                    "hmget",
                    vec![
                        key(0)?,
                        Value::Array((1..n).map(key).collect::<Result<Vec<_>>>()?),
                    ],
                )
                .await?,
            ),
            "HDEL" if n >= 2 => {
                let mut count = 0;
                for i in 1..n {
                    count += integer_value(call("hdel", vec![key(0)?, key(i)?]).await?);
                }
                Reply::Integer(count)
            }
            "HSET" | "HMSET" | "HSETNX" if n >= 3 && n % 2 == 1 && (name != "HSETNX" || n == 3) => {
                let mut fields = Vec::<(String, Value)>::new();
                for i in (1..n).step_by(2) {
                    let field = string(&args[i])?;
                    if let Some((_, v)) = fields.iter_mut().find(|(k, _)| k == &field) {
                        *v = val(i + 1)?;
                    } else {
                        fields.push((field, val(i + 1)?));
                    }
                }
                let before = call(
                    "hmget",
                    vec![
                        key(0)?,
                        Value::Array(
                            fields
                                .iter()
                                .map(|(k, _)| Value::String(k.clone()))
                                .collect(),
                        ),
                    ],
                )
                .await?;
                let count = arr(before)
                    .iter()
                    .filter(|v| **v == Value::Undefined)
                    .count() as i64;
                if name == "HSETNX" && count == 0 {
                    return Ok(Reply::Integer(0));
                }
                let ttl = integer_value(call("pttl", vec![key(0)?]).await?);
                let mut a = vec![key(0)?, Value::Object(fields)];
                if ttl > 0 {
                    a.push(object(vec![("ttl", number(ttl))]));
                }
                call("hmset", a).await?;
                if name == "HMSET" {
                    Reply::ok()
                } else {
                    Reply::Integer(count)
                }
            }
            "HINCRBY" | "HINCRBYFLOAT" if n == 3 => {
                let ttl = integer_value(call("pttl", vec![key(0)?]).await?);
                if name == "HINCRBY" {
                    let v = call("hincrby", vec![key(0)?, key(1)?, num(2)?]).await?;
                    if ttl > 0 {
                        call(
                            "hset",
                            vec![
                                key(0)?,
                                key(1)?,
                                v.clone(),
                                object(vec![("ttl", number(ttl))]),
                            ],
                        )
                        .await?;
                    }
                    integer(v)
                } else {
                    let v = call("hget", vec![key(0)?, key(1)?]).await?;
                    let prior = if v == Value::Undefined {
                        0.
                    } else {
                        float(&bytes(&v))?
                    };
                    let sum = prior + float(&args[2])?;
                    if !sum.is_finite() {
                        return Err(invalid("increment would produce NaN or Infinity"));
                    }
                    let out = format!("{:.14e}", sum).parse::<f64>().unwrap().to_string();
                    let mut a = vec![key(0)?, key(1)?, Value::String(out.clone())];
                    if ttl > 0 {
                        a.push(object(vec![("ttl", number(ttl))]));
                    }
                    call("hset", a).await?;
                    Reply::bulk(out)
                }
            }
            "COPY" if (2..=5).contains(&n) => {
                let mut replace = false;
                let mut i = 2;
                while i < n {
                    match upper(&args[i]).as_str() {
                        "REPLACE" => {
                            replace = true;
                            i += 1;
                        }
                        "DB" if i + 1 < n && args[i + 1] == b"0" => {
                            i += 2;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                let scope = |key: String| {
                    ctx.identity.as_ref().map_or(key.clone(), |(id, _)| {
                        crate::scope::Scope::new(id).key(&key)
                    })
                };
                Reply::Integer(i64::from(
                    self.core
                        .copy_key(
                            &scope(string(&args[0])?),
                            &scope(string(&args[1])?),
                            replace,
                        )
                        .await?,
                ))
            }
            "BITOP" if n >= 3 => {
                let op = upper(&args[0]);
                if !matches!(op.as_str(), "AND" | "OR" | "XOR" | "NOT") || op == "NOT" && n != 3 {
                    return Err(invalid("syntax error"));
                }
                let keys = (2..n).map(key).collect::<Result<Vec<_>>>()?;
                let inputs = arr(call("mget", vec![Value::Array(keys)]).await?)
                    .iter()
                    .map(bytes)
                    .collect::<Vec<_>>();
                let size = inputs.iter().map(Vec::len).max().unwrap_or(0);
                let mut output = vec![0; size];
                for (i, byte) in output.iter_mut().enumerate() {
                    let mut column = inputs.iter().map(|b| *b.get(i).unwrap_or(&0));
                    let first = column.next().unwrap_or(0);
                    *byte = match op.as_str() {
                        "NOT" => !first,
                        "AND" => column.fold(first, |a, b| a & b),
                        "OR" => column.fold(first, |a, b| a | b),
                        _ => column.fold(first, |a, b| a ^ b),
                    };
                }
                if size == 0 {
                    call("del", vec![key(1)?]).await?;
                } else {
                    call("set", vec![key(1)?, Value::Bytes(output)]).await?;
                }
                Reply::Integer(size as i64)
            }
            "HRANDFIELD" if (1..=3).contains(&n) => {
                let Value::Object(mut fields) = call("hgetall", vec![key(0)?]).await? else {
                    return Ok(Reply::Bulk(None));
                };
                let count = if n == 1 { 1 } else { int(&args[1])? };
                if count.unsigned_abs() > 1_000_000 {
                    return Err(invalid("count out of range"));
                }
                let with_values = n == 3 && upper(&args[2]) == "WITHVALUES";
                if n == 3 && !with_values {
                    return Err(invalid("syntax error"));
                }
                let mut selected = vec![];
                for _ in 0..count.unsigned_abs() {
                    if fields.is_empty() {
                        break;
                    }
                    let i = (getrandom::u64().map_err(|_| invalid("Random source unavailable"))?
                        % fields.len() as u64) as usize;
                    let (k, v) = if count < 0 {
                        fields[i].clone()
                    } else {
                        fields.swap_remove(i)
                    };
                    if n == 1 {
                        return Ok(Reply::bulk(k));
                    }
                    if with_values && ctx.protocol == 3 {
                        selected.push(Reply::Array(vec![Reply::bulk(k), bulk(v)]));
                    } else {
                        selected.push(Reply::bulk(k));
                        if with_values {
                            selected.push(bulk(v));
                        }
                    }
                }
                if n == 1 {
                    Reply::Bulk(None)
                } else {
                    Reply::Array(selected)
                }
            }
            "TIME" if n == 0 => {
                let now = self.core.now();
                Reply::Array(vec![
                    Reply::bulk((now / 1000).to_string()),
                    Reply::bulk(((now % 1000) * 1000).to_string()),
                ])
            }
            "CONFIG" if n >= 2 && upper(&args[0]) == "GET" => Reply::Map(
                vec![(Reply::bulk("databases"), Reply::bulk("1"))]
                    .into_iter()
                    .filter(|_| {
                        args[1..].iter().any(|p| {
                            ssdb_core::core::glob_matches(&String::from_utf8_lossy(p), "databases")
                        })
                    })
                    .collect(),
            ),
            _ => {
                return Err(invalid(format!(
                    "unknown command '{}'",
                    name.to_lowercase()
                )));
            }
        };
        Ok(result)
    }
}

pub(super) fn bounds(name: &str) -> Option<(usize, Option<usize>)> {
    Some(match name {
        "APPEND" => (2, Some(2)),
        "AUTH" => (1, Some(2)),
        "BITCOUNT" => (1, Some(4)),
        "BITOP" => (3, None),
        "BLMOVE" => (5, Some(5)),
        "BLPOP" => (2, None),
        "BRPOP" => (2, None),
        "BRPOPLPUSH" => (3, Some(3)),
        "CLIENT" => (1, None),
        "COMMAND" => (0, None),
        "CONFIG" => (1, None),
        "COPY" => (2, Some(5)),
        "DBSIZE" => (0, Some(0)),
        "DECR" => (1, Some(1)),
        "DECRBY" => (2, Some(2)),
        "DEL" => (1, None),
        "DISCARD" => (0, Some(0)),
        "ECHO" => (1, Some(1)),
        "EXEC" => (0, Some(0)),
        "EXISTS" => (1, None),
        "EXPIRE" => (2, Some(4)),
        "EXPIREAT" => (2, Some(4)),
        "EXPIRETIME" => (1, Some(1)),
        "FLUSHALL" => (0, Some(1)),
        "FLUSHDB" => (0, Some(1)),
        "GEOADD" => (4, None),
        "GEODIST" => (3, Some(4)),
        "GEOPOS" => (1, None),
        "GEOSEARCH" => (6, None),
        "GET" => (1, Some(1)),
        "GETBIT" => (2, Some(2)),
        "GETDEL" => (1, Some(1)),
        "GETEX" => (1, Some(3)),
        "GETRANGE" => (3, Some(3)),
        "GETSET" => (2, Some(2)),
        "HDEL" => (2, None),
        "HELLO" => (0, None),
        "HEXISTS" => (2, Some(2)),
        "HGET" => (2, Some(2)),
        "HGETALL" => (1, Some(1)),
        "HINCRBY" => (3, Some(3)),
        "HINCRBYFLOAT" => (3, Some(3)),
        "HKEYS" => (1, Some(1)),
        "HLEN" => (1, Some(1)),
        "HMGET" => (2, None),
        "HMSET" => (3, None),
        "HRANDFIELD" => (1, Some(3)),
        "HSCAN" => (2, None),
        "HSET" => (3, None),
        "HSETNX" => (3, Some(3)),
        "HSTRLEN" => (2, Some(2)),
        "HVALS" => (1, Some(1)),
        "INCR" => (1, Some(1)),
        "INCRBY" => (2, Some(2)),
        "INCRBYFLOAT" => (2, Some(2)),
        "INFO" => (0, None),
        "KEYS" => (1, Some(1)),
        "LINDEX" => (2, Some(2)),
        "LINSERT" => (4, Some(4)),
        "LLEN" => (1, Some(1)),
        "LMOVE" => (4, Some(4)),
        "LPOP" => (1, Some(2)),
        "LPOS" => (2, Some(8)),
        "LPUSH" => (2, None),
        "LPUSHX" => (2, None),
        "LRANGE" => (3, Some(3)),
        "LREM" => (3, Some(3)),
        "LSET" => (3, Some(3)),
        "LTRIM" => (3, Some(3)),
        "MGET" => (1, None),
        "MSET" => (2, None),
        "MSETNX" => (2, None),
        "MULTI" => (0, Some(0)),
        "PERSIST" => (1, Some(1)),
        "PEXPIRE" => (2, Some(4)),
        "PEXPIREAT" => (2, Some(4)),
        "PEXPIRETIME" => (1, Some(1)),
        "PFADD" => (1, None),
        "PFCOUNT" => (1, None),
        "PFMERGE" => (1, None),
        "PING" => (0, Some(1)),
        "PSETEX" => (3, Some(3)),
        "PSUBSCRIBE" => (1, None),
        "PTTL" => (1, Some(1)),
        "PUBLISH" => (2, Some(2)),
        "PUBSUB" => (1, None),
        "PUNSUBSCRIBE" => (0, None),
        "QUIT" => (0, None),
        "RANDOMKEY" => (0, Some(0)),
        "RENAME" => (2, Some(2)),
        "RENAMENX" => (2, Some(2)),
        "RESET" => (0, Some(0)),
        "RPOP" => (1, Some(2)),
        "RPOPLPUSH" => (2, Some(2)),
        "RPUSH" => (2, None),
        "RPUSHX" => (2, None),
        "SADD" => (2, None),
        "SCAN" => (1, None),
        "SCARD" => (1, Some(1)),
        "SDIFF" => (1, None),
        "SDIFFSTORE" => (1, None),
        "SELECT" => (1, Some(1)),
        "SET" => (2, None),
        "SETBIT" => (3, Some(3)),
        "SETEX" => (3, Some(3)),
        "SETNX" => (2, Some(2)),
        "SETRANGE" => (3, Some(3)),
        "SINTER" => (1, None),
        "SINTERCARD" => (2, None),
        "SINTERSTORE" => (1, None),
        "SISMEMBER" => (2, Some(2)),
        "SMEMBERS" => (1, Some(1)),
        "SMISMEMBER" => (2, None),
        "SMOVE" => (3, Some(3)),
        "SPOP" => (1, Some(2)),
        "SRANDMEMBER" => (1, Some(2)),
        "SREM" => (2, None),
        "SSCAN" => (2, None),
        "STRLEN" => (1, Some(1)),
        "SUBSCRIBE" => (1, None),
        "SUNION" => (1, None),
        "SUNIONSTORE" => (1, None),
        "TIME" => (0, Some(0)),
        "TOUCH" => (1, None),
        "TTL" => (1, Some(1)),
        "TYPE" => (1, Some(1)),
        "UNLINK" => (1, None),
        "UNSUBSCRIBE" => (0, None),
        "UNWATCH" => (0, Some(0)),
        "WATCH" => (1, None),
        "XADD" => (4, None),
        "XDEL" => (2, None),
        "XLEN" => (1, Some(1)),
        "XREAD" => (3, None),
        "XTRIM" => (3, None),
        "ZADD" => (3, None),
        "ZCARD" => (1, Some(1)),
        "ZCOUNT" => (3, Some(3)),
        "ZINCRBY" => (3, Some(3)),
        "ZLEXCOUNT" => (3, Some(3)),
        "ZMSCORE" => (2, None),
        "ZPOPMAX" => (1, None),
        "ZPOPMIN" => (1, None),
        "ZRANDMEMBER" => (1, Some(3)),
        "ZRANGE" => (3, None),
        "ZRANGEBYLEX" => (3, Some(6)),
        "ZRANGEBYSCORE" => (3, None),
        "ZRANK" => (2, Some(2)),
        "ZREM" => (2, None),
        "ZREMRANGEBYLEX" => (3, Some(3)),
        "ZREMRANGEBYRANK" => (3, Some(3)),
        "ZREMRANGEBYSCORE" => (3, Some(3)),
        "ZREVRANGE" => (3, Some(4)),
        "ZREVRANGEBYSCORE" => (3, None),
        "ZREVRANK" => (2, Some(2)),
        "ZSCAN" => (2, None),
        "ZSCORE" => (2, Some(2)),
        _ => return None,
    })
}
