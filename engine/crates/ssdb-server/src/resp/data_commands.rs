//! Redis command translations using the same engine as HTTP and gRPC.
use super::*;
use ssdb_core::core::CoreError;
type Result<T> = std::result::Result<T, CoreError>;
fn invalid(msg: impl Into<String>) -> CoreError {
    CoreError::Type(msg.into())
}
fn string(b: &[u8]) -> Result<String> {
    String::from_utf8(b.to_vec())
        .map_err(|_| invalid("binary (non UTF-8) keys and fields are not supported"))
}
/// The key as stored: inside the signed-in server's namespace.
fn scoped(ctx: &Context, key: &[u8]) -> Result<String> {
    let key = string(key)?;
    Ok(ctx.identity.as_ref().map_or(key.clone(), |(id, _)| {
        crate::scope::Scope::new(id).key(&key)
    }))
}
fn popped(items: Vec<(String, f64)>) -> Vec<Value> {
    items
        .into_iter()
        .map(|(member, score)| {
            object(vec![
                ("member", Value::String(member)),
                ("score", Value::Number(score)),
            ])
        })
        .collect()
}
/// Longest wait between two checks when no write woke a blocked client.
const RECHECK: std::time::Duration = std::time::Duration::from_secs(1);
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
        Value::Object(fields)
            if fields
                .iter()
                .any(|(k, v)| k == "type" && v == &Value::String("Buffer".into())) =>
        {
            match fields.iter().find(|(k, _)| k == "data").map(|(_, v)| v) {
                Some(Value::Array(a))
                    if a.iter().all(
                        |v| matches!(v,Value::Number(n) if n.fract()==0.&&*n>=0.&&*n<=255.),
                    ) =>
                {
                    a.iter()
                        .map(|v| {
                            if let Value::Number(n) = v {
                                *n as u8
                            } else {
                                0
                            }
                        })
                        .collect()
                }
                _ => v.to_storage_json().into_bytes(),
            }
        }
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
fn field<'a>(v: &'a Value, key: &str) -> &'a Value {
    if let Value::Object(fields) = v {
        fields
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v)
            .unwrap_or(&Value::Undefined)
    } else {
        &Value::Undefined
    }
}
fn score(v: &Value) -> f64 {
    if let Value::Number(n) = v {
        *n
    } else {
        f64::NAN
    }
}
fn scores(values: Vec<Value>, protocol: u8) -> Reply {
    let mut output = vec![];
    for item in values {
        let pair = vec![
            bulk(field(&item, "member").clone()),
            Reply::Double(score(field(&item, "score"))),
        ];
        if protocol == 3 {
            output.push(Reply::Array(pair));
        } else {
            output.extend(pair);
        }
    }
    Reply::Array(output)
}
fn stream_entries(v: Value) -> Reply {
    Reply::Array(
        arr(v)
            .into_iter()
            .map(|entry| {
                let fields = match field(&entry, "fields") {
                    Value::Object(fields) => Reply::Array(
                        fields
                            .iter()
                            .flat_map(|(k, v)| [Reply::bulk(k.clone()), bulk(v.clone())])
                            .collect(),
                    ),
                    // An entry deleted while pending (XREADGROUP history, XCLAIM).
                    Value::Null => Reply::NullArray,
                    _ => Reply::Array(vec![]),
                };
                Reply::Array(vec![bulk(field(&entry, "id").clone()), fields])
            })
            .collect(),
    )
}
fn geo_distance(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (lon1, lat1) = a;
    let (lon2, lat2) = b;
    let u = ((lat2 - lat1).to_radians() / 2.).sin();
    let v = ((lon2 - lon1).to_radians() / 2.).sin();
    2. * 6372797.560856
        * (u * u + lat1.to_radians().cos() * lat2.to_radians().cos() * v * v)
            .clamp(0., 1.)
            .sqrt()
            .asin()
}
fn coordinates(v: &Value) -> (f64, f64) {
    (score(field(v, "longitude")), score(field(v, "latitude")))
}
fn meters(unit: &[u8]) -> Result<f64> {
    match upper(unit).as_str() {
        "M" => Ok(1.),
        "KM" => Ok(1000.),
        "MI" => Ok(1609.34),
        "FT" => Ok(0.3048),
        _ => Err(invalid(
            "unsupported unit provided. please use M, KM, FT, MI",
        )),
    }
}
fn stream_id(value: &str) -> Result<(u64, u64)> {
    let (ms, seq) = value.split_once('-').unwrap_or((value, "0"));
    let parse = |s: &str| {
        s.parse::<u64>()
            .map_err(|_| invalid("Invalid stream ID specified as stream command argument"))
    };
    Ok((parse(ms)?, parse(seq)?))
}
enum Trim {
    Length(usize),
    Minimum((u64, u64)),
}
impl Trim {
    fn apply(&self, items: &mut Vec<Value>) -> Result<usize> {
        let before = items.len();
        match self {
            Self::Length(size) => {
                items.drain(..before.saturating_sub(*size));
            }
            Self::Minimum(id) => {
                let mut first = 0;
                for entry in items.iter() {
                    let value = String::from_utf8_lossy(&bytes(field(entry, "id"))).into_owned();
                    if stream_id(&value)? >= *id {
                        break;
                    }
                    first += 1;
                }
                items.drain(..first);
            }
        }
        Ok(before - items.len())
    }
}
/// MAXLEN, MINID, or MAXAGE <ms> (an SSDiskDB extension: MINID of now - ms).
fn trim_option(args: &[Vec<u8>], at: usize, now: u64) -> Result<Option<(Trim, usize)>> {
    let Some(word) = args.get(at).map(|a| upper(a)) else {
        return Ok(None);
    };
    if !matches!(word.as_str(), "MAXLEN" | "MINID" | "MAXAGE") {
        return Ok(None);
    }
    let mut next = at + 1;
    if args
        .get(next)
        .is_some_and(|a| matches!(a.as_slice(), b"~" | b"="))
    {
        next += 1;
    }
    let threshold = args.get(next).ok_or_else(|| invalid("syntax error"))?;
    next += 1;
    let trim = if word == "MAXLEN" {
        Trim::Length(usize::try_from(int(threshold)?).map_err(|_| invalid("invalid count"))?)
    } else if word == "MAXAGE" {
        let age = u64::try_from(int(threshold)?).map_err(|_| invalid("invalid age"))?;
        Trim::Minimum((now.saturating_sub(age), 0))
    } else {
        Trim::Minimum(stream_id(&string(threshold)?)?)
    };
    if args.get(next).is_some_and(|a| upper(a) == "LIMIT") {
        let _limit = int(args.get(next + 1).ok_or_else(|| invalid("syntax error"))?)?;
        next += 2;
    }
    Ok(Some((trim, next)))
}
fn options(args: &[Vec<u8>]) -> Result<(String, usize, Option<String>)> {
    let mut pattern = "*".to_owned();
    let mut count = 10;
    let mut kind = None;
    if args.len() % 2 != 0 {
        return Err(invalid("syntax error"));
    }
    for part in args.chunks_exact(2) {
        match upper(&part[0]).as_str() {
            "MATCH" => pattern = string(&part[1])?,
            "COUNT" => {
                count = usize::try_from(int(&part[1])?)
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or_else(|| invalid("syntax error"))?;
            }
            "TYPE" => kind = Some(string(&part[1])?),
            _ => return Err(invalid("syntax error")),
        }
    }
    Ok((pattern, count, kind))
}
impl Server {
    pub(super) async fn blocking_command(
        &self,
        ctx: &mut Context,
        name: &str,
        args: &[Vec<u8>],
    ) -> Result<Reply> {
        let n = args.len();
        let timeout = if matches!(name, "XREAD" | "XREADGROUP") {
            let i = args
                .iter()
                .position(|a| upper(a) == "BLOCK")
                .ok_or_else(|| invalid("syntax error"))?;
            int(args.get(i + 1).ok_or_else(|| invalid("syntax error"))?)? as f64 / 1000.
        } else {
            float(
                args.last()
                    .ok_or_else(|| invalid("wrong number of arguments"))?,
            )?
        };
        if !(0. ..=1e9).contains(&timeout) {
            return Err(invalid("timeout is out of range"));
        }
        if name == "BLMOVE" && n != 5
            || name == "BRPOPLPUSH" && n != 3
            || !matches!(name, "XREAD" | "XREADGROUP") && n < 2
        {
            return Err(invalid("wrong number of arguments"));
        }
        let deadline = if timeout == 0. {
            None
        } else {
            Some(tokio::time::Instant::now() + std::time::Duration::from_secs_f64(timeout))
        };
        let mut stream_args = args.to_vec();
        if name == "XREAD" {
            let at = stream_args
                .iter()
                .position(|a| upper(a) == "STREAMS")
                .ok_or_else(|| invalid("syntax error"))?;
            let count = (n - at - 1) / 2;
            if count == 0 || (n - at - 1) % 2 != 0 {
                return Err(invalid("syntax error"));
            }
            for i in 0..count {
                if stream_args[at + 1 + count + i] == b"$" {
                    let v = self
                        .data(
                            ctx,
                            "xrange",
                            vec![Value::String(string(&stream_args[at + 1 + i])?)],
                        )
                        .await?;
                    let id = arr(v)
                        .last()
                        .map(|v| bytes(field(v, "id")))
                        .unwrap_or_else(|| b"0-0".to_vec());
                    stream_args[at + 1 + count + i] = id;
                }
            }
        }
        use ssdb_core::blocking::WaitKey;
        let wait_keys = if matches!(name, "XREAD" | "XREADGROUP") {
            let at = stream_args
                .iter()
                .position(|a| upper(a) == "STREAMS")
                .unwrap_or(0);
            let count = (n - at - 1) / 2;
            stream_args[at + 1..at + 1 + count]
                .iter()
                .map(|k| scoped(ctx, k).map(WaitKey::Stream))
                .collect::<Result<Vec<_>>>()?
        } else if matches!(name, "BLMOVE" | "BRPOPLPUSH") {
            vec![WaitKey::List(scoped(ctx, &args[0])?)]
        } else if matches!(name, "BZPOPMIN" | "BZPOPMAX") {
            args[..n - 1]
                .iter()
                .map(|k| scoped(ctx, k).map(WaitKey::ZSet))
                .collect::<Result<Vec<_>>>()?
        } else {
            args[..n - 1]
                .iter()
                .map(|k| scoped(ctx, k).map(WaitKey::List))
                .collect::<Result<Vec<_>>>()?
        };
        // Registered before the first check, so a push in between is not missed.
        let wait = self.core.wait_keys(&wait_keys);
        loop {
            {
                let _guard = self.gate.lock().await;
                if name == "XREADGROUP" {
                    let reply = Box::pin(self.data_command(ctx, "XREADGROUP", args)).await?;
                    if !matches!(reply, Reply::NullArray) {
                        return Ok(reply);
                    }
                } else if name == "XREAD" {
                    let reply = Box::pin(self.data_command(ctx, "XREAD", &stream_args)).await?;
                    if !matches!(reply, Reply::NullArray) {
                        return Ok(reply);
                    }
                } else if matches!(name, "BLMOVE" | "BRPOPLPUSH") {
                    let (from_left, to_left) = if name == "BRPOPLPUSH" {
                        (false, true)
                    } else {
                        let side = |a: &[u8]| match upper(a).as_str() {
                            "LEFT" => Ok(true),
                            "RIGHT" => Ok(false),
                            _ => Err(invalid("syntax error")),
                        };
                        (side(&args[2])?, side(&args[3])?)
                    };
                    let moved = self
                        .core
                        .lmove(
                            &scoped(ctx, &args[0])?,
                            &scoped(ctx, &args[1])?,
                            from_left,
                            to_left,
                        )
                        .await?;
                    if let Some(v) = moved {
                        return Ok(bulk(v));
                    }
                } else if matches!(name, "BZPOPMIN" | "BZPOPMAX") {
                    for key in &args[..n - 1] {
                        let popped = self
                            .core
                            .zpop(&scoped(ctx, key)?, 1, name == "BZPOPMAX")
                            .await?;
                        if let Some((member, score)) = popped.into_iter().next() {
                            return Ok(Reply::Array(vec![
                                Reply::bulk(key.clone()),
                                Reply::bulk(member),
                                Reply::Double(score),
                            ]));
                        }
                    }
                } else {
                    for key in &args[..n - 1] {
                        let v = self
                            .data(
                                ctx,
                                if name == "BLPOP" { "lpop" } else { "rpop" },
                                vec![Value::String(string(key)?)],
                            )
                            .await?;
                        if v != Value::Undefined {
                            return Ok(Reply::Array(vec![Reply::bulk(key.clone()), bulk(v)]));
                        }
                    }
                }
            }
            let now = tokio::time::Instant::now();
            if deadline.is_some_and(|d| now >= d) {
                return Ok(Reply::NullArray);
            }
            let pause = deadline.map_or(RECHECK, |d| (d - now).min(RECHECK));
            tokio::select! {
                _ = wait.changed() => {}
                _ = tokio::time::sleep(pause) => {}
            }
        }
    }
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
            Box::pin(async move { self.data(ctx, &op, a).await })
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
            "SCAN" if n >= 1 => {
                let prefix = ctx.channel_prefix();
                let position = self
                    .cursors
                    .lock()
                    .unwrap()
                    .position(&prefix, &string(&args[0])?)
                    .ok_or_else(|| invalid("invalid cursor; start the scan again from 0"))?;
                let (pattern, count, kind) = options(&args[1..])?;
                let mut opts = vec![
                    ("cursor", Value::String(position)),
                    ("match", Value::String(pattern)),
                    ("count", Value::Number(count as f64)),
                ];
                if let Some(kind) = kind {
                    opts.push(("type", Value::String(kind)));
                }
                let v = call("scanKeys", vec![object(opts)]).await?;
                let Value::String(cursor) = field(&v, "cursor") else {
                    return Err(invalid("Invalid scan result"));
                };
                let next = self.cursors.lock().unwrap().save(prefix, cursor.clone());
                Reply::Array(vec![Reply::bulk(next), array(field(&v, "keys").clone())])
            }
            "HSCAN" | "SSCAN" | "ZSCAN" if n >= 2 => {
                let (pattern, _, _) = options(&args[2..])?;
                let mut rows = vec![];
                let matches = |v: &Value| {
                    ssdb_core::core::glob_matches(&pattern, &String::from_utf8_lossy(&bytes(v)))
                };
                if name == "HSCAN" {
                    if let Value::Object(fields) = call("hgetall", vec![key(0)?]).await? {
                        for (k, v) in fields {
                            let k = Value::String(k);
                            if matches(&k) {
                                rows.extend([bulk(k), bulk(v)]);
                            }
                        }
                    }
                } else if name == "SSCAN" {
                    for v in arr(call("smembers", vec![key(0)?]).await?) {
                        if matches(&v) {
                            rows.push(bulk(v));
                        }
                    }
                } else {
                    for v in arr(call(
                        "zrange",
                        vec![
                            key(0)?,
                            number(0),
                            number(-1),
                            object(vec![("withScores", Value::Bool(true))]),
                        ],
                    )
                    .await?)
                    {
                        let m = field(&v, "member");
                        if matches(m) {
                            rows.extend([bulk(m.clone()), bulk(field(&v, "score").clone())]);
                        }
                    }
                }
                Reply::Array(vec![Reply::bulk("0"), Reply::Array(rows)])
            }
            "LPUSH" | "RPUSH" | "LPUSHX" | "RPUSHX" if n >= 2 => {
                if name.ends_with('X') && integer_value(call("llen", vec![key(0)?]).await?) == 0 {
                    return Ok(Reply::Integer(0));
                }
                integer(
                    call(
                        if name.starts_with('L') {
                            "lpush"
                        } else {
                            "rpush"
                        },
                        vec![
                            key(0)?,
                            Value::Array(args[1..].iter().map(|v| arg(v)).collect()),
                        ],
                    )
                    .await?,
                )
            }
            "LRANGE" if n == 3 => array(call("lrange", vec![key(0)?, num(1)?, num(2)?]).await?),
            "LLEN" if n == 1 => integer(call("llen", vec![key(0)?]).await?),
            "LINDEX" if n == 2 => bulk(call("lindex", vec![key(0)?, num(1)?]).await?),
            "LPOP" | "RPOP" if (1..=2).contains(&n) => {
                if n == 1 {
                    bulk(call(&lower, vec![key(0)?]).await?)
                } else {
                    let count = usize::try_from(int(&args[1])?)
                        .map_err(|_| invalid("value is out of range"))?;
                    let len = integer_value(call("llen", vec![key(0)?]).await?) as usize;
                    if len == 0 {
                        return Ok(Reply::NullArray);
                    }
                    let mut out = vec![];
                    for _ in 0..count.min(len) {
                        out.push(bulk(call(&lower, vec![key(0)?]).await?));
                    }
                    Reply::Array(out)
                }
            }
            "LTRIM" | "LSET" | "LREM" | "LINSERT" if n >= 2 => {
                let name_key = string(&args[0])?;
                let scoped = ctx.channel_prefix() + &name_key;
                self.core
                    .edit_list(&scoped, |items| {
                        let len = items.len();
                        match name {
                            "LTRIM" if n == 3 => {
                                *items = items[range(len, int(&args[1])?, int(&args[2])?)].to_vec();
                                Ok(Reply::ok())
                            }
                            "LSET" if n == 3 => {
                                if len == 0 {
                                    return Err(invalid("no such key"));
                                }
                                let index = int(&args[1])?;
                                let index = if index < 0 { len as i64 + index } else { index };
                                if index < 0 || index >= len as i64 {
                                    return Err(invalid("index out of range"));
                                }
                                items[index as usize] = val(2)?;
                                Ok(Reply::ok())
                            }
                            "LREM" if n == 3 => {
                                let count = int(&args[1])?;
                                let needle = &args[2];
                                let mut removed = 0;
                                if count < 0 {
                                    for i in (0..items.len()).rev() {
                                        if bytes(&items[i]) == *needle
                                            && removed < count.unsigned_abs()
                                        {
                                            items.remove(i);
                                            removed += 1;
                                        }
                                    }
                                } else {
                                    items.retain(|item| {
                                        if bytes(item) == *needle
                                            && (count == 0 || removed < count as u64)
                                        {
                                            removed += 1;
                                            false
                                        } else {
                                            true
                                        }
                                    });
                                }
                                Ok(Reply::Integer(removed as i64))
                            }
                            "LINSERT" if n == 4 => {
                                if items.is_empty() {
                                    return Ok(Reply::Integer(0));
                                }
                                let offset = match upper(&args[1]).as_str() {
                                    "BEFORE" => 0,
                                    "AFTER" => 1,
                                    _ => return Err(invalid("syntax error")),
                                };
                                let Some(i) = items.iter().position(|v| bytes(v) == args[2]) else {
                                    return Ok(Reply::Integer(-1));
                                };
                                items.insert(i + offset, val(3)?);
                                Ok(Reply::Integer(items.len() as i64))
                            }
                            _ => Err(bad()),
                        }
                    })
                    .await?
            }
            "LPOS" if (2..=8).contains(&n) && n % 2 == 0 => {
                let mut rank = 1i64;
                let mut count = None;
                for option in args[2..].chunks_exact(2) {
                    match upper(&option[0]).as_str() {
                        "RANK" => rank = int(&option[1])?,
                        "COUNT" => {
                            count = Some(
                                usize::try_from(int(&option[1])?)
                                    .map_err(|_| invalid("invalid count"))?,
                            )
                        }
                        "MAXLEN" => {
                            if int(&option[1])? < 0 {
                                return Err(invalid("invalid count"));
                            }
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                if rank == 0 {
                    return Err(invalid("RANK can't be zero"));
                }
                let items = arr(call("lrange", vec![key(0)?, number(0), number(-1)]).await?);
                let mut found = items
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| bytes(v) == args[1])
                    .map(|(i, _)| i as i64)
                    .collect::<Vec<_>>();
                if rank < 0 {
                    found.reverse();
                }
                let mut found = found.into_iter().skip((rank.unsigned_abs() - 1) as usize);
                if let Some(count) = count {
                    Reply::Array(
                        found
                            .take(if count == 0 { usize::MAX } else { count })
                            .map(Reply::Integer)
                            .collect(),
                    )
                } else {
                    found.next().map_or(Reply::Bulk(None), Reply::Integer)
                }
            }
            "LMOVE" | "RPOPLPUSH" if n == if name == "LMOVE" { 4 } else { 2 } => {
                let (left_src, left_dst) = if name == "RPOPLPUSH" {
                    (false, true)
                } else {
                    (upper(&args[2]) == "LEFT", upper(&args[3]) == "LEFT")
                };
                if name == "LMOVE"
                    && !args[2..4]
                        .iter()
                        .all(|a| matches!(upper(a).as_str(), "LEFT" | "RIGHT"))
                {
                    return Err(invalid("syntax error"));
                }
                match self
                    .core
                    .lmove(
                        &scoped(ctx, &args[0])?,
                        &scoped(ctx, &args[1])?,
                        left_src,
                        left_dst,
                    )
                    .await?
                {
                    Some(v) => bulk(v),
                    None => Reply::Bulk(None),
                }
            }
            "SADD" | "SREM" if n >= 2 => integer(
                call(
                    &lower,
                    vec![
                        key(0)?,
                        Value::Array(args[1..].iter().map(|v| arg(v)).collect()),
                    ],
                )
                .await?,
            ),
            "SMEMBERS" if n == 1 => Reply::Set(
                arr(call("smembers", vec![key(0)?]).await?)
                    .into_iter()
                    .map(bulk)
                    .collect(),
            ),
            "SCARD" if n == 1 => integer(call("scard", vec![key(0)?]).await?),
            "SISMEMBER" if n == 2 => integer(call("sismember", vec![key(0)?, val(1)?]).await?),
            "SMISMEMBER" if n >= 2 => {
                let mut out = vec![];
                for i in 1..n {
                    out.push(integer(call("sismember", vec![key(0)?, val(i)?]).await?));
                }
                Reply::Array(out)
            }
            "SMOVE" if n == 3 => {
                let v = val(2)?;
                let removed = integer_value(
                    call("srem", vec![key(0)?, Value::Array(vec![v.clone()])]).await?,
                );
                if removed > 0 {
                    call("sadd", vec![key(1)?, Value::Array(vec![v])]).await?;
                }
                Reply::Integer(removed)
            }
            "SPOP" | "SRANDMEMBER" if (1..=2).contains(&n) => {
                let mut values = arr(call("smembers", vec![key(0)?]).await?);
                let count = if n == 2 { int(&args[1])? } else { 1 };
                if count < 0 && name == "SPOP" || count.unsigned_abs() > 1_000_000 {
                    return Err(invalid("count out of range"));
                }
                let mut result = vec![];
                for _ in 0..count.unsigned_abs() {
                    if values.is_empty() {
                        break;
                    }
                    let i = (getrandom::u64().map_err(|_| invalid("Random source unavailable"))?
                        % values.len() as u64) as usize;
                    let value = if count < 0 {
                        values[i].clone()
                    } else {
                        values.swap_remove(i)
                    };
                    result.push(value);
                }
                if name == "SPOP" && !result.is_empty() {
                    call("srem", vec![key(0)?, Value::Array(result.clone())]).await?;
                }
                if n == 1 {
                    bulk(result.pop().unwrap_or(Value::Undefined))
                } else {
                    array(Value::Array(result))
                }
            }
            "SINTER" | "SUNION" | "SDIFF" | "SINTERSTORE" | "SUNIONSTORE" | "SDIFFSTORE"
            | "SINTERCARD"
                if n >= 1 =>
            {
                let stored = name.ends_with("STORE");
                let cardinal = name == "SINTERCARD";
                let (start, end) = if cardinal {
                    let k = usize::try_from(int(&args[0])?).map_err(|_| bad())?;
                    if k == 0 || k >= n {
                        return Err(bad());
                    }
                    (1, k + 1)
                } else {
                    (usize::from(stored), n)
                };
                if start >= end {
                    return Err(bad());
                }
                let mut values = arr(call("smembers", vec![key(start)?]).await?);
                for i in start + 1..end {
                    let other = arr(call("smembers", vec![key(i)?]).await?);
                    let exists = |v: &Value| other.iter().any(|x| bytes(x) == bytes(v));
                    if name.starts_with("SINTER") {
                        values.retain(exists);
                    } else if name.starts_with("SDIFF") {
                        values.retain(|v| !exists(v));
                    } else {
                        for v in other {
                            if !values.iter().any(|x| bytes(x) == bytes(&v)) {
                                values.push(v);
                            }
                        }
                    }
                }
                if cardinal {
                    let limit = if end + 2 == n && upper(&args[end]) == "LIMIT" {
                        int(&args[end + 1])?
                    } else if end == n {
                        0
                    } else {
                        return Err(bad());
                    };
                    Reply::Integer(if limit > 0 {
                        limit.min(values.len() as i64)
                    } else {
                        values.len() as i64
                    })
                } else if stored {
                    let len = values.len();
                    call("del", vec![key(0)?]).await?;
                    if len > 0 {
                        call("sadd", vec![key(0)?, Value::Array(values)]).await?;
                    }
                    Reply::Integer(len as i64)
                } else {
                    Reply::Set(values.into_iter().map(bulk).collect())
                }
            }
            "ZADD" if n >= 3 => {
                let mut at = 1;
                let mut flags = vec![];
                while at < n
                    && matches!(
                        upper(&args[at]).as_str(),
                        "NX" | "XX" | "GT" | "LT" | "CH" | "INCR"
                    )
                {
                    flags.push(upper(&args[at]));
                    at += 1;
                }
                let has = |flag: &str| flags.iter().any(|f| f == flag);
                if at >= n
                    || (n - at) % 2 != 0
                    || has("NX") && (has("XX") || has("GT") || has("LT"))
                    || has("GT") && has("LT")
                    || has("INCR") && n - at != 2
                {
                    return Err(invalid("syntax error"));
                }
                let ttl = integer_value(call("pttl", vec![key(0)?]).await?);
                let mut count = 0;
                let mut increment = Value::Undefined;
                for i in (at..n).step_by(2) {
                    let member = key(i + 1)?;
                    let old = call("zscore", vec![key(0)?, member.clone()]).await?;
                    let previous = score(&old);
                    let exists = previous.is_finite();
                    let mut next = float(&args[i])?;
                    if has("INCR") && exists {
                        next += previous;
                    }
                    if has("NX") && exists
                        || has("XX") && !exists
                        || exists
                            && ((has("GT") && next <= previous) || (has("LT") && next >= previous))
                    {
                        continue;
                    }
                    let mut a = vec![key(0)?, member, Value::Number(next)];
                    if ttl > 0 {
                        a.push(object(vec![("ttl", number(ttl))]));
                    }
                    call("zset", a).await?;
                    if !exists || has("CH") && next != previous {
                        count += 1;
                    }
                    increment = Value::Number(next);
                }
                if has("INCR") {
                    if increment == Value::Undefined {
                        Reply::Bulk(None)
                    } else {
                        Reply::Double(score(&increment))
                    }
                } else {
                    Reply::Integer(count)
                }
            }
            "ZCARD" if n == 1 => integer(call("zcard", vec![key(0)?]).await?),
            "ZSCORE" | "ZRANK" | "ZREVRANK" if n == 2 => {
                let v = call(&lower, vec![key(0)?, key(1)?]).await?;
                if v == Value::Undefined {
                    Reply::Bulk(None)
                } else if name == "ZSCORE" {
                    Reply::Double(score(&v))
                } else {
                    integer(v)
                }
            }
            "ZMSCORE" if n >= 2 => {
                let mut values = vec![];
                for i in 1..n {
                    let v = call("zscore", vec![key(0)?, key(i)?]).await?;
                    values.push(if v == Value::Undefined {
                        Reply::Bulk(None)
                    } else {
                        Reply::Double(score(&v))
                    });
                }
                Reply::Array(values)
            }
            "ZREM" if n >= 2 => {
                let mut count = 0;
                for i in 1..n {
                    count += integer_value(call("zrem", vec![key(0)?, key(i)?]).await?);
                }
                Reply::Integer(count)
            }
            "ZINCRBY" if n == 3 => Reply::Double(score(
                &call(
                    "zincrby",
                    vec![key(0)?, key(2)?, Value::Number(float(&args[1])?)],
                )
                .await?,
            )),
            "ZCOUNT" | "ZREMRANGEBYSCORE" if n == 3 => {
                integer(call(&lower, vec![key(0)?, key(1)?, key(2)?]).await?)
            }
            "ZRANGE" | "ZREVRANGE" | "ZRANGEBYSCORE" | "ZREVRANGEBYSCORE" if n >= 3 => {
                let mut by_score = name.ends_with("BYSCORE");
                let mut rev = name.starts_with("ZREV");
                let mut scored = false;
                let mut opts = vec![];
                let mut at = 3;
                while at < n {
                    match upper(&args[at]).as_str() {
                        "BYSCORE" => by_score = true,
                        "REV" => rev = true,
                        "WITHSCORES" => scored = true,
                        "LIMIT" if at + 2 < n => {
                            opts.push(("offset", num(at + 1)?));
                            opts.push(("count", num(at + 2)?));
                            at += 2;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                    at += 1;
                }
                opts.push(("withScores", Value::Bool(scored)));
                let op = match (by_score, rev) {
                    (true, true) => "zrevrangebyscore",
                    (true, false) => "zrangebyscore",
                    (false, true) => "zrevrange",
                    _ => "zrange",
                };
                let v = call(
                    op,
                    vec![
                        key(0)?,
                        if by_score { key(1)? } else { num(1)? },
                        if by_score { key(2)? } else { num(2)? },
                        object(opts),
                    ],
                )
                .await?;
                if scored {
                    scores(arr(v), ctx.protocol)
                } else {
                    array(v)
                }
            }
            "ZPOPMIN" | "ZPOPMAX" if (1..=2).contains(&n) => {
                let count = if n == 2 { int(&args[1])? } else { 1 };
                if count < 0 {
                    return Err(invalid("value is out of range"));
                }
                if count == 0 {
                    return Ok(Reply::Array(vec![]));
                }
                let v = popped(
                    self.core
                        .zpop(&scoped(ctx, &args[0])?, count as usize, name == "ZPOPMAX")
                        .await?,
                );
                scores(v, if n == 2 { ctx.protocol } else { 2 })
            }
            "ZUNION" | "ZINTER" | "ZDIFF" | "ZUNIONSTORE" | "ZINTERSTORE" | "ZDIFFSTORE" => {
                let stored = name.ends_with("STORE");
                let first = usize::from(stored);
                let count =
                    usize::try_from(int(args.get(first).ok_or_else(bad)?)?).map_err(|_| bad())?;
                let start = first + 1;
                let end = start
                    .checked_add(count)
                    .filter(|end| *end <= n && count > 0)
                    .ok_or_else(bad)?;
                let mut weights = vec![1.; count];
                let mut aggregate = "SUM".to_owned();
                let mut scored = false;
                let mut at = end;
                while at < n {
                    match upper(&args[at]).as_str() {
                        "WEIGHTS" if at + count < n => {
                            for (i, w) in weights.iter_mut().enumerate() {
                                *w = float(&args[at + 1 + i])?;
                            }
                            at += count + 1;
                        }
                        "AGGREGATE" if at + 1 < n => {
                            aggregate = upper(&args[at + 1]);
                            at += 2;
                        }
                        "WITHSCORES" if !stored => {
                            scored = true;
                            at += 1;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                if !matches!(aggregate.as_str(), "SUM" | "MIN" | "MAX") {
                    return Err(invalid("syntax error"));
                }
                let mut entries = std::collections::BTreeMap::<String, f64>::new();
                for (i, weight) in weights.iter().enumerate() {
                    let v = arr(call(
                        "zrange",
                        vec![
                            key(start + i)?,
                            number(0),
                            number(-1),
                            object(vec![("withScores", Value::Bool(true))]),
                        ],
                    )
                    .await?);
                    let other = v
                        .iter()
                        .map(|item| {
                            (
                                String::from_utf8_lossy(&bytes(field(item, "member"))).into_owned(),
                                score(field(item, "score")) * weight,
                            )
                        })
                        .collect::<std::collections::BTreeMap<_, _>>();
                    if i == 0 {
                        entries = other;
                        continue;
                    }
                    if name.starts_with("ZDIFF") {
                        entries.retain(|k, _| !other.contains_key(k));
                        continue;
                    }
                    if name.starts_with("ZINTER") {
                        entries.retain(|k, _| other.contains_key(k));
                    }
                    for (k, v) in other {
                        if let Some(old) = entries.get_mut(&k) {
                            *old = match aggregate.as_str() {
                                "MIN" => old.min(v),
                                "MAX" => old.max(v),
                                _ => *old + v,
                            };
                        } else if name.starts_with("ZUNION") {
                            entries.insert(k, v);
                        }
                    }
                }
                let mut items = entries.into_iter().collect::<Vec<_>>();
                items.sort_by(|a, b| a.1.total_cmp(&b.1).then(a.0.cmp(&b.0)));
                if stored {
                    call("del", vec![key(0)?]).await?;
                    for (k, v) in &items {
                        call(
                            "zset",
                            vec![key(0)?, Value::String(k.clone()), Value::Number(*v)],
                        )
                        .await?;
                    }
                    Reply::Integer(items.len() as i64)
                } else if scored {
                    scores(
                        items
                            .into_iter()
                            .map(|(k, v)| {
                                object(vec![
                                    ("member", Value::String(k)),
                                    ("score", Value::Number(v)),
                                ])
                            })
                            .collect(),
                        ctx.protocol,
                    )
                } else {
                    Reply::Array(items.into_iter().map(|(k, _)| Reply::bulk(k)).collect())
                }
            }
            "ZRANGEBYLEX" | "ZLEXCOUNT" | "ZREMRANGEBYLEX" if n >= 3 => {
                let min = string(&args[1])?;
                let max = string(&args[2])?;
                let mut values = arr(call("zrange", vec![key(0)?, number(0), number(-1)]).await?);
                values.retain(|v| {
                    let s = String::from_utf8_lossy(&bytes(v)).into_owned();
                    let lo = min == "-"
                        || min.strip_prefix('[').is_some_and(|x| s.as_str() >= x)
                        || min.strip_prefix('(').is_some_and(|x| s.as_str() > x);
                    let hi = max == "+"
                        || max.strip_prefix('[').is_some_and(|x| s.as_str() <= x)
                        || max.strip_prefix('(').is_some_and(|x| s.as_str() < x);
                    lo && hi
                });
                if n == 6 && upper(&args[3]) == "LIMIT" {
                    values = values
                        .into_iter()
                        .skip(int(&args[4])?.max(0) as usize)
                        .take(int(&args[5])?.max(0) as usize)
                        .collect();
                }
                if name == "ZLEXCOUNT" {
                    Reply::Integer(values.len() as i64)
                } else if name == "ZREMRANGEBYLEX" {
                    let mut count = 0;
                    for v in values {
                        count += integer_value(call("zrem", vec![key(0)?, v]).await?);
                    }
                    Reply::Integer(count)
                } else {
                    array(Value::Array(values))
                }
            }
            "ZREMRANGEBYRANK" if n == 3 => {
                let items = arr(call("zrange", vec![key(0)?, num(1)?, num(2)?]).await?);
                let mut count = 0;
                for item in items {
                    count += integer_value(call("zrem", vec![key(0)?, item]).await?);
                }
                Reply::Integer(count)
            }
            "ZRANDMEMBER" if (1..=3).contains(&n) => {
                let mut items = arr(call(
                    "zrange",
                    vec![
                        key(0)?,
                        number(0),
                        number(-1),
                        object(vec![("withScores", Value::Bool(true))]),
                    ],
                )
                .await?);
                let count = if n == 1 { 1 } else { int(&args[1])? };
                if count.unsigned_abs() > 1_000_000 || n == 3 && upper(&args[2]) != "WITHSCORES" {
                    return Err(invalid("invalid count or syntax"));
                }
                let mut picked = vec![];
                for _ in 0..count.unsigned_abs() {
                    if items.is_empty() {
                        break;
                    }
                    let i = (getrandom::u64().map_err(|_| invalid("Random source unavailable"))?
                        % items.len() as u64) as usize;
                    picked.push(if count < 0 {
                        items[i].clone()
                    } else {
                        items.swap_remove(i)
                    });
                }
                if n == 1 {
                    bulk(
                        picked
                            .first()
                            .map(|v| field(v, "member").clone())
                            .unwrap_or(Value::Undefined),
                    )
                } else if n == 3 {
                    scores(picked, ctx.protocol)
                } else {
                    Reply::Array(
                        picked
                            .iter()
                            .map(|v| bulk(field(v, "member").clone()))
                            .collect(),
                    )
                }
            }
            "XADD" if n >= 4 => {
                let mut at = 1;
                if upper(&args[at]) == "NOMKSTREAM" {
                    at += 1;
                    if arr(call("xrange", vec![key(0)?]).await?).is_empty() {
                        return Ok(Reply::Bulk(None));
                    }
                }
                let trim = trim_option(args, at, self.core.now())?;
                if let Some((_, next)) = &trim {
                    at = *next;
                }
                if at + 2 >= n || (n - at - 1) % 2 != 0 {
                    return Err(bad());
                }
                let mut fields = vec![];
                for i in (at + 1..n).step_by(2) {
                    fields.push((string(&args[i])?, val(i + 1)?));
                }
                let added = call("xadd", vec![key(0)?, Value::Object(fields), key(at)?]).await?;
                if let Some((trim, _)) = trim {
                    let scoped = ctx.channel_prefix() + &string(&args[0])?;
                    self.core
                        .edit_stream(&scoped, |entries| trim.apply(entries))
                        .await?;
                }
                bulk(added)
            }
            "XDEL" if n >= 2 => {
                let ids = args[1..]
                    .iter()
                    .map(|v| stream_id(&string(v)?))
                    .collect::<Result<std::collections::HashSet<_>>>()?;
                let scoped = ctx.channel_prefix() + &string(&args[0])?;
                let removed = self
                    .core
                    .edit_stream(&scoped, |entries| {
                        let before = entries.len();
                        entries.retain(|entry| {
                            stream_id(&String::from_utf8_lossy(&bytes(field(entry, "id"))))
                                .is_ok_and(|id| !ids.contains(&id))
                        });
                        Ok(before - entries.len())
                    })
                    .await?;
                Reply::Integer(removed as i64)
            }
            "XTRIM" if n >= 3 => {
                let (trim, _) = trim_option(args, 1, self.core.now())?
                    .filter(|(_, next)| *next == n)
                    .ok_or_else(|| invalid("syntax error"))?;
                let scoped = ctx.channel_prefix() + &string(&args[0])?;
                Reply::Integer(
                    self.core
                        .edit_stream(&scoped, |entries| trim.apply(entries))
                        .await? as i64,
                )
            }
            "XRANGE" | "XREVRANGE" if n == 3 || n == 5 => {
                let rev = name == "XREVRANGE";
                let mut a = vec![
                    key(0)?,
                    key(if rev { 2 } else { 1 })?,
                    key(if rev { 1 } else { 2 })?,
                ];
                let limit = if n == 5 && upper(&args[3]) == "COUNT" {
                    Some(usize::try_from(int(&args[4])?).map_err(|_| invalid("invalid count"))?)
                } else if n == 3 {
                    None
                } else {
                    return Err(invalid("syntax error"));
                };
                if limit == Some(0) {
                    return Ok(Reply::Array(vec![]));
                }
                if !rev {
                    if let Some(limit) = limit {
                        a.push(Value::Number(limit as f64));
                    }
                }
                let mut values = arr(call("xrange", a).await?);
                if rev {
                    values.reverse();
                    if let Some(limit) = limit {
                        values.truncate(limit);
                    }
                }
                stream_entries(Value::Array(values))
            }
            "XGROUP" if n >= 2 => {
                let sub = upper(&args[0]);
                let key = scoped(ctx, &args[1])?;
                let group = || args.get(2).map(|g| string(g)).ok_or_else(bad)?;
                match (sub.as_str(), n) {
                    ("CREATE", 4..=6) => {
                        let mut mkstream = false;
                        for option in &args[4..] {
                            match upper(option).as_str() {
                                "MKSTREAM" => mkstream = true,
                                "ENTRIESREAD" => {}
                                _ if option.iter().all(u8::is_ascii_digit) => {}
                                _ => return Err(invalid("syntax error")),
                            }
                        }
                        self.core
                            .xgroup_create(&key, &group()?, &string(&args[3])?, mkstream)
                            .await?;
                        Reply::ok()
                    }
                    ("DESTROY", 3) => {
                        Reply::Integer(i64::from(self.core.xgroup_destroy(&key, &group()?).await?))
                    }
                    ("SETID", 4 | 6) => {
                        self.core
                            .xgroup_setid(&key, &group()?, &string(&args[3])?)
                            .await?;
                        Reply::ok()
                    }
                    ("CREATECONSUMER", 4) => Reply::Integer(i64::from(
                        self.core
                            .xgroup_createconsumer(&key, &group()?, &string(&args[3])?)
                            .await?,
                    )),
                    ("DELCONSUMER", 4) => Reply::Integer(
                        self.core
                            .xgroup_delconsumer(&key, &group()?, &string(&args[3])?)
                            .await? as i64,
                    ),
                    _ => {
                        return Err(invalid(format!(
                            "unknown subcommand or wrong number of arguments for 'XGROUP {sub}'"
                        )));
                    }
                }
            }
            "XREADGROUP" if n >= 6 => {
                if upper(&args[0]) != "GROUP" {
                    return Err(invalid("syntax error"));
                }
                let (group, consumer) = (string(&args[1])?, string(&args[2])?);
                let at = args
                    .iter()
                    .position(|a| upper(a) == "STREAMS")
                    .ok_or_else(|| invalid("syntax error"))?;
                let count = (n - at - 1) / 2;
                if count == 0 || (n - at - 1) % 2 != 0 {
                    return Err(invalid(
                        "Unbalanced 'xreadgroup' list of streams: for each stream key an ID or '>' must be specified.",
                    ));
                }
                let (mut limit, mut noack) = (None, false);
                let mut i = 3;
                while i < at {
                    match upper(&args[i]).as_str() {
                        "COUNT" if i + 1 < at => {
                            limit = Some(
                                usize::try_from(int(&args[i + 1])?)
                                    .map_err(|_| invalid("invalid count"))?,
                            );
                            i += 2;
                        }
                        "BLOCK" if i + 1 < at => {
                            if int(&args[i + 1])? < 0 {
                                return Err(invalid("timeout is negative"));
                            }
                            i += 2;
                        }
                        "NOACK" => {
                            noack = true;
                            i += 1;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                let mut rows = vec![];
                for k in 0..count {
                    let name = &args[at + 1 + k];
                    let start = string(&args[at + 1 + count + k])?;
                    let entries = self
                        .core
                        .xreadgroup(&scoped(ctx, name)?, &group, &consumer, &start, limit, noack)
                        .await?;
                    // New-entry reads leave out empty streams; history reads keep them.
                    if !entries.is_empty() || start != ">" {
                        rows.push((
                            Reply::bulk(name.clone()),
                            stream_entries(Value::Array(entries)),
                        ));
                    }
                }
                if rows.is_empty() {
                    Reply::NullArray
                } else if ctx.protocol == 3 {
                    Reply::Map(rows)
                } else {
                    Reply::Array(
                        rows.into_iter()
                            .map(|(k, v)| Reply::Array(vec![k, v]))
                            .collect(),
                    )
                }
            }
            "XACK" if n >= 3 => {
                let ids = args[2..]
                    .iter()
                    .map(|a| string(a))
                    .collect::<Result<Vec<_>>>()?;
                Reply::Integer(
                    self.core
                        .xack(&scoped(ctx, &args[0])?, &string(&args[1])?, &ids)
                        .await? as i64,
                )
            }
            "XPENDING" if n >= 2 => {
                let (key, group) = (scoped(ctx, &args[0])?, string(&args[1])?);
                if n == 2 {
                    let sum = self.core.xpending_summary(&key, &group).await?;
                    let Some((low, high)) = sum.range else {
                        return Ok(Reply::Array(vec![
                            Reply::Integer(0),
                            Reply::Bulk(None),
                            Reply::Bulk(None),
                            Reply::NullArray,
                        ]));
                    };
                    return Ok(Reply::Array(vec![
                        Reply::Integer(sum.count as i64),
                        Reply::bulk(low),
                        Reply::bulk(high),
                        Reply::Array(
                            sum.consumers
                                .into_iter()
                                .map(|(c, k)| {
                                    Reply::Array(vec![Reply::bulk(c), Reply::bulk(k.to_string())])
                                })
                                .collect(),
                        ),
                    ]));
                }
                let mut at = 2;
                let mut idle = None;
                if upper(&args[2]) == "IDLE" {
                    idle = Some(
                        u64::try_from(int(args.get(3).ok_or_else(bad)?)?)
                            .map_err(|_| invalid("invalid idle"))?,
                    );
                    at = 4;
                }
                if !(n == at + 3 || n == at + 4) {
                    return Err(invalid("syntax error"));
                }
                let count = usize::try_from(int(&args[at + 2])?).unwrap_or(0);
                let consumer = if n == at + 4 {
                    Some(string(&args[at + 3])?)
                } else {
                    None
                };
                let rows = self
                    .core
                    .xpending(
                        &key,
                        &group,
                        idle,
                        &string(&args[at])?,
                        &string(&args[at + 1])?,
                        count,
                        consumer.as_deref(),
                    )
                    .await?;
                Reply::Array(
                    rows.into_iter()
                        .map(|r| {
                            Reply::Array(vec![
                                Reply::bulk(r.id),
                                Reply::bulk(r.consumer),
                                Reply::Integer(r.idle as i64),
                                Reply::Integer(r.deliveries as i64),
                            ])
                        })
                        .collect(),
                )
            }
            "XCLAIM" if n >= 5 => {
                let min_idle = u64::try_from(int(&args[3])?)
                    .map_err(|_| invalid("Invalid min-idle-time argument for XCLAIM"))?;
                let mut options = ssdb_core::stream_group::ClaimOptions::default();
                let mut ids = vec![];
                let mut i = 4;
                while i < n {
                    let word = upper(&args[i]);
                    let next = || {
                        args.get(i + 1)
                            .ok_or_else(bad)
                            .and_then(|v| int(v))
                            .and_then(|v| u64::try_from(v).map_err(|_| bad()))
                    };
                    match word.as_str() {
                        "IDLE" => {
                            options.idle = Some(next()?);
                            i += 2;
                        }
                        "TIME" => {
                            options.time = Some(next()?);
                            i += 2;
                        }
                        "RETRYCOUNT" => {
                            options.retry_count = Some(next()?);
                            i += 2;
                        }
                        "LASTID" => i += 2,
                        "FORCE" => {
                            options.force = true;
                            i += 1;
                        }
                        "JUSTID" => {
                            options.just_id = true;
                            i += 1;
                        }
                        _ if options.idle.is_none()
                            && options.time.is_none()
                            && options.retry_count.is_none()
                            && !options.force
                            && !options.just_id =>
                        {
                            ids.push(string(&args[i])?);
                            i += 1;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                if ids.is_empty() {
                    return Err(bad());
                }
                let got = self
                    .core
                    .xclaim(
                        &scoped(ctx, &args[0])?,
                        &string(&args[1])?,
                        &string(&args[2])?,
                        min_idle,
                        &ids,
                        &options,
                    )
                    .await?;
                if options.just_id {
                    Reply::Array(got.into_iter().map(bulk).collect())
                } else {
                    stream_entries(Value::Array(got))
                }
            }
            "XAUTOCLAIM" if n >= 5 => {
                let min_idle = u64::try_from(int(&args[3])?)
                    .map_err(|_| invalid("Invalid min-idle-time argument for XAUTOCLAIM"))?;
                let (mut count, mut just_id) = (100usize, false);
                let mut i = 5;
                while i < n {
                    match upper(&args[i]).as_str() {
                        "COUNT" if i + 1 < n => {
                            count = usize::try_from(int(&args[i + 1])?)
                                .ok()
                                .filter(|c| *c > 0)
                                .ok_or_else(|| invalid("COUNT must be > 0"))?;
                            i += 2;
                        }
                        "JUSTID" => {
                            just_id = true;
                            i += 1;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                let (next, claimed, deleted) = self
                    .core
                    .xautoclaim(
                        &scoped(ctx, &args[0])?,
                        &string(&args[1])?,
                        &string(&args[2])?,
                        min_idle,
                        &string(&args[4])?,
                        count,
                        just_id,
                    )
                    .await?;
                Reply::Array(vec![
                    Reply::bulk(next),
                    if just_id {
                        Reply::Array(claimed.into_iter().map(bulk).collect())
                    } else {
                        stream_entries(Value::Array(claimed))
                    },
                    Reply::Array(deleted.into_iter().map(Reply::bulk).collect()),
                ])
            }
            "XINFO" if n == 2 && upper(&args[0]) == "GROUPS" => {
                let groups = self.core.xinfo_groups(&scoped(ctx, &args[1])?).await?;
                Reply::Array(
                    groups
                        .into_iter()
                        .map(|g| {
                            let pairs = vec![
                                (Reply::bulk("name"), Reply::bulk(g.name)),
                                (Reply::bulk("consumers"), Reply::Integer(g.consumers as i64)),
                                (Reply::bulk("pending"), Reply::Integer(g.pending as i64)),
                                (
                                    Reply::bulk("last-delivered-id"),
                                    Reply::bulk(g.last_delivered),
                                ),
                                (Reply::bulk("entries-read"), Reply::Bulk(None)),
                                (Reply::bulk("lag"), Reply::Integer(g.lag as i64)),
                            ];
                            if ctx.protocol == 3 {
                                Reply::Map(pairs)
                            } else {
                                Reply::Array(pairs.into_iter().flat_map(|(k, v)| [k, v]).collect())
                            }
                        })
                        .collect(),
                )
            }
            "XLEN" if n == 1 => {
                Reply::Integer(arr(call("xrange", vec![key(0)?]).await?).len() as i64)
            }
            "XREAD" if n >= 3 => {
                let at = args
                    .iter()
                    .position(|a| upper(a) == "STREAMS")
                    .ok_or_else(|| invalid("syntax error"))?;
                let count = (n - at - 1) / 2;
                if count == 0 || (n - at - 1) % 2 != 0 {
                    return Err(invalid("syntax error"));
                }
                let mut streams = vec![];
                for i in 0..count {
                    streams.push((string(&args[at + 1 + i])?, key(at + 1 + count + i)?));
                }
                let mut read_args = vec![Value::Object(streams)];
                if at % 2 != 0 {
                    return Err(invalid("syntax error"));
                }
                for option in args[..at].chunks_exact(2) {
                    match upper(&option[0]).as_str() {
                        "COUNT" => {
                            let count = int(&option[1])?;
                            if count < 0 {
                                return Err(invalid("invalid count"));
                            }
                            read_args.push(number(count));
                        }
                        "BLOCK" => {
                            if int(&option[1])? < 0 {
                                return Err(invalid("invalid timeout"));
                            }
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                let rows = arr(call("xread", read_args).await?);
                if rows.is_empty() {
                    Reply::NullArray
                } else if ctx.protocol == 3 {
                    Reply::Map(
                        rows.into_iter()
                            .map(|r| {
                                (
                                    bulk(field(&r, "key").clone()),
                                    stream_entries(field(&r, "entries").clone()),
                                )
                            })
                            .collect(),
                    )
                } else {
                    Reply::Array(
                        rows.into_iter()
                            .map(|r| {
                                Reply::Array(vec![
                                    bulk(field(&r, "key").clone()),
                                    stream_entries(field(&r, "entries").clone()),
                                ])
                            })
                            .collect(),
                    )
                }
            }
            "GEOADD" if n >= 4 && (n - 1) % 3 == 0 => {
                let mut entries = vec![];
                for i in (1..n).step_by(3) {
                    entries.push(object(vec![
                        ("longitude", Value::Number(float(&args[i])?)),
                        ("latitude", Value::Number(float(&args[i + 1])?)),
                        ("member", key(i + 2)?),
                    ]));
                }
                integer(call("geoadd", vec![key(0)?, Value::Array(entries)]).await?)
            }
            "GEODIST" if n == 3 || n == 4 => {
                let entries = self
                    .core
                    .geo_entries(&(ctx.channel_prefix() + &string(&args[0])?))
                    .await?;
                let find = |v: &[u8]| entries.iter().find(|e| bytes(field(e, "member")) == v);
                if let (Some(a), Some(b)) = (find(&args[1]), find(&args[2])) {
                    let m = if n == 4 { meters(&args[3])? } else { 1. };
                    Reply::bulk(format!(
                        "{:.4}",
                        geo_distance(coordinates(a), coordinates(b)) / m
                    ))
                } else {
                    Reply::Bulk(None)
                }
            }
            "GEOPOS" if n >= 2 => {
                let entries = self
                    .core
                    .geo_entries(&(ctx.channel_prefix() + &string(&args[0])?))
                    .await?;
                Reply::Array(
                    args[1..]
                        .iter()
                        .map(|name| {
                            entries
                                .iter()
                                .find(|e| bytes(field(e, "member")) == *name)
                                .map_or(Reply::NullArray, |e| {
                                    let (lon, lat) = coordinates(e);
                                    Reply::Array(vec![Reply::Double(lon), Reply::Double(lat)])
                                })
                        })
                        .collect(),
                )
            }
            "GEOSEARCH" if n >= 6 => {
                let entries = self
                    .core
                    .geo_entries(&(ctx.channel_prefix() + &string(&args[0])?))
                    .await?;
                let mut at = 1;
                let mut center = None;
                let mut radius = None;
                let mut box_size = None;
                let mut m = 1.;
                let mut order = "".to_owned();
                let mut limit = None;
                let mut with_coord = false;
                let mut with_dist = false;
                while at < n {
                    match upper(&args[at]).as_str() {
                        "FROMMEMBER" if at + 1 < n => {
                            center = entries
                                .iter()
                                .find(|e| bytes(field(e, "member")) == args[at + 1])
                                .map(coordinates);
                            at += 2;
                        }
                        "FROMLONLAT" if at + 2 < n => {
                            center = Some((float(&args[at + 1])?, float(&args[at + 2])?));
                            at += 3;
                        }
                        "BYRADIUS" if at + 2 < n => {
                            radius = Some(float(&args[at + 1])?);
                            m = meters(&args[at + 2])?;
                            at += 3;
                        }
                        "BYBOX" if at + 3 < n => {
                            box_size = Some((float(&args[at + 1])?, float(&args[at + 2])?));
                            m = meters(&args[at + 3])?;
                            at += 4;
                        }
                        "ASC" | "DESC" => {
                            order = upper(&args[at]);
                            at += 1;
                        }
                        "COUNT" if at + 1 < n => {
                            limit = Some(
                                usize::try_from(int(&args[at + 1])?)
                                    .map_err(|_| invalid("invalid count"))?,
                            );
                            at += 2;
                            if at < n && upper(&args[at]) == "ANY" {
                                at += 1;
                            }
                        }
                        "WITHDIST" => {
                            with_dist = true;
                            at += 1;
                        }
                        "WITHCOORD" => {
                            with_coord = true;
                            at += 1;
                        }
                        _ => return Err(invalid("syntax error")),
                    }
                }
                let center =
                    center.ok_or_else(|| invalid("could not decode requested zset member"))?;
                if radius.is_none() && box_size.is_none() {
                    return Err(invalid("syntax error"));
                }
                let mut found = entries
                    .into_iter()
                    .filter_map(|e| {
                        let point = coordinates(&e);
                        let distance = geo_distance(center, point);
                        let within = radius.map_or_else(
                            || {
                                box_size.is_some_and(|(w, h)| {
                                    geo_distance(center, (center.0, point.1)) <= h * m / 2.
                                        && geo_distance((center.0, point.1), point) <= w * m / 2.
                                })
                            },
                            |r| distance <= r * m,
                        );
                        within.then_some((e, distance))
                    })
                    .collect::<Vec<_>>();
                if !order.is_empty() || limit.is_some() {
                    found.sort_by(|a, b| {
                        if order == "DESC" {
                            b.1.total_cmp(&a.1)
                        } else {
                            a.1.total_cmp(&b.1)
                        }
                    });
                }
                if let Some(limit) = limit {
                    found.truncate(limit);
                }
                Reply::Array(
                    found
                        .into_iter()
                        .map(|(entry, distance)| {
                            let member = bulk(field(&entry, "member").clone());
                            if !with_coord && !with_dist {
                                return member;
                            }
                            let mut values = vec![member];
                            if with_dist {
                                values.push(Reply::bulk(format!("{:.4}", distance / m)));
                            }
                            if with_coord {
                                let (lon, lat) = coordinates(&entry);
                                values.push(Reply::Array(vec![
                                    Reply::Double(lon),
                                    Reply::Double(lat),
                                ]));
                            }
                            Reply::Array(values)
                        })
                        .collect(),
                )
            }
            "JSON.SET" if (3..=4).contains(&n) => {
                let path = string(&args[1])?;
                let path = Value::String(if path == "." {
                    "$".into()
                } else if path.starts_with(".") {
                    format!("${path}")
                } else {
                    path
                });
                if n == 4 {
                    let flag = upper(&args[3]);
                    if !matches!(flag.as_str(), "NX" | "XX") {
                        return Err(invalid("syntax error"));
                    }
                    let exists =
                        call("jsonget", vec![key(0)?, path.clone()]).await? != Value::Undefined;
                    if exists != (flag == "XX") {
                        return Ok(Reply::Bulk(None));
                    }
                }
                let value = Value::from_js(
                    ssdb_core::js_json::parse(&string(&args[2])?)
                        .map_err(|e| invalid(e.to_string()))?,
                );
                if call("jsonset", vec![key(0)?, value, path]).await? == Value::Bool(true) {
                    Reply::ok()
                } else {
                    Reply::Bulk(None)
                }
            }
            "JSON.GET" if (1..=2).contains(&n) => {
                let mut a = vec![key(0)?];
                if n == 2 {
                    let path = string(&args[1])?;
                    a.push(Value::String(if path == "." {
                        "$".into()
                    } else if path.starts_with(".") {
                        format!("${path}")
                    } else {
                        path
                    }));
                }
                let v = call("jsonget", a).await?;
                if v == Value::Undefined {
                    Reply::Bulk(None)
                } else if n == 2 && args[1].starts_with(b"$") {
                    Reply::bulk(Value::Array(vec![v]).to_storage_json())
                } else {
                    Reply::bulk(v.to_storage_json())
                }
            }
            "PFADD" if n >= 1 => integer(
                call(
                    "pfadd",
                    vec![
                        key(0)?,
                        Value::Array(args[1..].iter().map(|v| arg(v)).collect()),
                    ],
                )
                .await?,
            ),
            "PFCOUNT" if n >= 1 => integer(
                call(
                    "pfcount",
                    vec![Value::Array((0..n).map(key).collect::<Result<Vec<_>>>()?)],
                )
                .await?,
            ),
            "PFMERGE" if n >= 2 => {
                call(
                    "pfmerge",
                    vec![
                        key(0)?,
                        Value::Array((1..n).map(key).collect::<Result<Vec<_>>>()?),
                    ],
                )
                .await?;
                Reply::ok()
            }
            "COMMAND" => {
                let names = COMMANDS.split_ascii_whitespace();
                match args.first().map(|v| upper(v)).as_deref() {
                    Some("COUNT") => Reply::Integer(names.count() as i64),
                    Some("LIST") => {
                        Reply::Array(names.map(|n| Reply::bulk(n.to_lowercase())).collect())
                    }
                    Some("INFO") => {
                        Reply::Array(args[1..].iter().map(|_| Reply::Bulk(None)).collect())
                    }
                    Some("DOCS") => Reply::Map(vec![]),
                    _ => Reply::Array(vec![]),
                }
            }
            "JSON.DEL" if (1..=2).contains(&n) => {
                let path = if n == 1 {
                    "$".into()
                } else {
                    let s = string(&args[1])?;
                    if s == "." {
                        "$".into()
                    } else if s.starts_with(".") {
                        format!("${s}")
                    } else {
                        s
                    }
                };
                integer(call("jsondel", vec![key(0)?, Value::String(path)]).await?)
            }
            "TIME" if n == 0 => {
                let now = self.core.now();
                Reply::Array(vec![
                    Reply::bulk((now / 1000).to_string()),
                    Reply::bulk(((now % 1000) * 1000).to_string()),
                ])
            }
            "CONFIG" if n == 3 && upper(&args[0]) == "SET" => {
                if !String::from_utf8_lossy(&args[1]).eq_ignore_ascii_case("notify-keyspace-events")
                {
                    return Err(invalid(format!(
                        "Unsupported CONFIG parameter: {}",
                        String::from_utf8_lossy(&args[1])
                    )));
                }
                self.core
                    .set_keyspace_events(&String::from_utf8_lossy(&args[2]))
                    .map_err(|_| {
                        invalid("Invalid argument 'notify-keyspace-events' for CONFIG SET")
                    })?;
                Reply::ok()
            }
            "CONFIG" if n >= 2 && upper(&args[0]) == "GET" => Reply::Map(
                [
                    ("databases", "1".to_string()),
                    ("maxmemory", "0".to_string()),
                    ("maxmemory-policy", "noeviction".to_string()),
                    ("notify-keyspace-events", self.core.keyspace_events()),
                ]
                .into_iter()
                .filter(|(param, _)| {
                    args[1..].iter().any(|p| {
                        ssdb_core::core::glob_matches(
                            &String::from_utf8_lossy(p).to_lowercase(),
                            param,
                        )
                    })
                })
                .map(|(param, value)| (Reply::bulk(param), Reply::bulk(value)))
                .collect(),
            ),
            _ => {
                if bounds(name).is_some() {
                    return Err(bad());
                }
                self.core.record_unsupported_command(name);
                return Err(invalid(format!("unknown command '{name}'")));
            }
        };
        Ok(result)
    }
}

const COMMANDS: &str = "APPEND AUTH BITCOUNT BITOP BLMOVE BLPOP BRPOP BRPOPLPUSH BZPOPMAX BZPOPMIN CLIENT COMMAND CONFIG COPY DBSIZE DECR DECRBY DEL DISCARD ECHO EXEC EXISTS EXPIRE EXPIREAT EXPIRETIME FLUSHALL FLUSHDB GEOADD GEODIST GEOPOS GEOSEARCH GET GETBIT GETDEL GETEX GETRANGE GETSET HDEL HELLO HEXISTS HGET HGETALL HINCRBY HINCRBYFLOAT HKEYS HLEN HMGET HMSET HRANDFIELD HSCAN HSET HSETNX HSTRLEN HVALS INCR INCRBY INCRBYFLOAT INFO JSON.DEL JSON.GET JSON.SET KEYS LINDEX LINSERT LLEN LMOVE LPOP LPOS LPUSH LPUSHX LRANGE LREM LSET LTRIM MGET MSET MSETNX MULTI PERSIST PEXPIRE PEXPIREAT PEXPIRETIME PFADD PFCOUNT PFMERGE PING PSETEX PSUBSCRIBE PTTL PUBLISH PUBSUB PUNSUBSCRIBE QUIT RANDOMKEY RENAME RENAMENX RESET RPOP RPOPLPUSH RPUSH RPUSHX SADD SCAN SCARD SDIFF SDIFFSTORE SELECT SET SETBIT SETEX SETNX SETRANGE SINTER SINTERCARD SINTERSTORE SISMEMBER SMEMBERS SMISMEMBER SMOVE SPOP SRANDMEMBER SREM SSCAN STRLEN SUBSCRIBE SUNION SUNIONSTORE TIME TOUCH TTL TYPE UNLINK UNSUBSCRIBE UNWATCH WATCH XACK XADD XAUTOCLAIM XCLAIM XDEL XGROUP XINFO XLEN XPENDING XRANGE XREAD XREADGROUP XREVRANGE XTRIM ZADD ZCARD ZCOUNT ZDIFF ZDIFFSTORE ZINCRBY ZINTER ZINTERSTORE ZLEXCOUNT ZMSCORE ZPOPMAX ZPOPMIN ZRANDMEMBER ZRANGE ZRANGEBYLEX ZRANGEBYSCORE ZRANK ZREM ZREMRANGEBYLEX ZREMRANGEBYRANK ZREMRANGEBYSCORE ZREVRANGE ZREVRANGEBYSCORE ZREVRANK ZSCAN ZSCORE ZUNION ZUNIONSTORE";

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
        "JSON.SET" => (3, None),
        "JSON.GET" => (1, None),
        "JSON.DEL" => (1, None),
        "XRANGE" | "XREVRANGE" => (3, Some(5)),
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
        "XACK" => (3, None),
        "XAUTOCLAIM" => (5, None),
        "XCLAIM" => (5, None),
        "XGROUP" => (2, None),
        "XINFO" => (2, None),
        "XPENDING" => (2, None),
        "XREADGROUP" => (6, None),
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
