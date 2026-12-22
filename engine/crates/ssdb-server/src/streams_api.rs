//! 1.0 stream operations for the native API (step 12.4, event topics):
//! consumer groups, length, delete and trim. They sit next to the 95 frozen
//! operations (`catalog.json` is unchanged) and are reached the same way:
//! HTTP RPC, REST `POST /v1/<name>`, gRPC `Call` and the dashboard. Keys are
//! scoped to the caller's namespace like every other operation.
//! Design: `docs/superpowers/specs/2026-12-22-event-topics.md`.
use ssdb_core::{
    blocking::WaitKey,
    core::{Core, CoreError, Result},
    stream::StreamTrim,
    stream_group::ClaimOptions,
    value::Value,
};
use ssdb_storage::Storage;
use std::time::Duration;

/// Name and read-only flag of each 1.0 stream operation.
pub const OPERATIONS: &[(&str, bool)] = &[
    ("xlen", true),
    ("xdel", false),
    ("xtrim", false),
    ("xgroupCreate", false),
    ("xgroupDestroy", false),
    ("xgroupSetId", false),
    ("xgroupCreateConsumer", false),
    ("xgroupDelConsumer", false),
    ("xreadgroup", false),
    ("xack", false),
    ("xpending", true),
    ("xclaim", false),
    ("xautoclaim", false),
    ("xinfoGroups", true),
    ("streamNames", true),
    ("xrevrange", true),
];

/// Example arguments for the dashboard and `GET /v1`, as JSON.
pub fn example(name: &str) -> &'static str {
    match name {
        "xlen" => r#"["events"]"#,
        "streamNames" => "[]",
        "xrevrange" => r#"["events", "+", "-", 20]"#,
        "xdel" => r#"["events", ["1700000000000-0"]]"#,
        "xtrim" => r#"["events", {"maxage": 86400000}]"#,
        "xgroupCreate" => r#"["events", "billing", "$", {"mkstream": true}]"#,
        "xgroupDestroy" => r#"["events", "billing"]"#,
        "xgroupSetId" => r#"["events", "billing", "0-0"]"#,
        "xgroupCreateConsumer" | "xgroupDelConsumer" => r#"["events", "billing", "worker-1"]"#,
        "xreadgroup" => r#"["billing", "worker-1", {"events": ">"}, {"count": 10, "block": 5000}]"#,
        "xack" => r#"["events", "billing", ["1700000000000-0"]]"#,
        "xpending" => r#"["events", "billing"]"#,
        "xclaim" => r#"["events", "billing", "worker-2", 60000, ["1700000000000-0"]]"#,
        "xautoclaim" => r#"["events", "billing", "worker-2", 60000, "0-0", {"count": 10}]"#,
        "xinfoGroups" => r#"["events"]"#,
        _ => "[]",
    }
}

/// Longest `block` an `xreadgroup` call may wait, in milliseconds.
pub const MAX_BLOCK_MS: u64 = 60_000;
const RECHECK: Duration = Duration::from_secs(1);

/// Whether `name` is one of these operations.
pub fn is_stream_operation(name: &str) -> bool {
    OPERATIONS.iter().any(|(n, _)| *n == name)
}

pub(crate) fn bad(message: impl Into<String>) -> CoreError {
    CoreError::Type(message.into())
}
pub(crate) fn arg<'a>(args: &'a [Value], i: usize, what: &str) -> Result<&'a Value> {
    match args.get(i) {
        None | Some(Value::Undefined) => Err(bad(format!("Missing argument {}: {what}", i + 1))),
        Some(v) => Ok(v),
    }
}
pub(crate) fn text<'a>(args: &'a [Value], i: usize, what: &str) -> Result<&'a str> {
    match arg(args, i, what)? {
        Value::String(s) => Ok(s),
        _ => Err(bad(format!("Argument {} ({what}) must be a string", i + 1))),
    }
}
pub(crate) fn optional_text<'a>(
    args: &'a [Value],
    i: usize,
    default: &'a str,
    what: &str,
) -> Result<&'a str> {
    match args.get(i) {
        None | Some(Value::Undefined | Value::Null) => Ok(default),
        _ => text(args, i, what),
    }
}
pub(crate) fn whole(value: &Value, what: &str) -> Result<u64> {
    match value {
        Value::Number(n) if *n >= 0.0 && n.fract() == 0.0 && *n <= 9007199254740991.0 => {
            Ok(*n as u64)
        }
        _ => Err(bad(format!("{what} must be a whole number, 0 or more"))),
    }
}
pub(crate) fn ids(args: &[Value], i: usize, what: &str) -> Result<Vec<String>> {
    match arg(args, i, what)? {
        Value::Array(items) => items
            .iter()
            .map(|v| match v {
                Value::String(s) => Ok(s.clone()),
                _ => Err(bad(format!("{what} must be an array of stream IDs"))),
            })
            .collect(),
        Value::String(s) => Ok(vec![s.clone()]),
        _ => Err(bad(format!("{what} must be an array of stream IDs"))),
    }
}
/// The options object at `i` (absent means empty).
pub(crate) fn options(args: &[Value], i: usize) -> Result<&[(String, Value)]> {
    match args.get(i) {
        None | Some(Value::Undefined | Value::Null) => Ok(&[]),
        Some(Value::Object(fields)) => Ok(fields),
        _ => Err(bad(format!("Argument {} must be an options object", i + 1))),
    }
}
pub(crate) fn option<'a>(fields: &'a [(String, Value)], name: &str) -> Option<&'a Value> {
    fields
        .iter()
        .find(|(k, v)| k == name && !matches!(v, Value::Undefined | Value::Null))
        .map(|(_, v)| v)
}
pub(crate) fn flag(fields: &[(String, Value)], name: &str) -> Result<bool> {
    match option(fields, name) {
        None => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(bad(format!("{name} must be true or false"))),
    }
}
pub(crate) fn number_option(fields: &[(String, Value)], name: &str) -> Result<Option<u64>> {
    option(fields, name).map(|v| whole(v, name)).transpose()
}
pub(crate) fn s(text: impl Into<String>) -> Value {
    Value::String(text.into())
}
pub(crate) fn n(number: usize) -> Value {
    Value::Number(number as f64)
}
pub(crate) fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Object(fields.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

/// Run a 1.0 stream operation. `prefix` is the caller's namespace prefix
/// (empty for the dashboard's unscoped calls).
pub async fn call<S: Storage>(
    core: &Core<S>,
    prefix: &str,
    name: &str,
    args: &[Value],
) -> Result<Value> {
    let key =
        |i: usize| -> Result<String> { Ok(format!("{prefix}{}", text(args, i, "stream key")?)) };
    match name {
        "streamNames" => crate::queues_api::names(core, "x", prefix).await,
        // Newest first (end, start, count), as Redis XREVRANGE; read like RESP's.
        "xrevrange" => {
            let bound = |i: usize, default: &str| {
                args.get(i)
                    .filter(|v| !matches!(v, Value::Undefined))
                    .cloned()
                    .unwrap_or_else(|| Value::String(default.into()))
            };
            let count = match args.get(3) {
                None | Some(Value::Undefined) => None,
                Some(v) => Some(whole(v, "count")? as usize),
            };
            let mut entries = core
                .xrange(&key(0)?, &bound(2, "-"), &bound(1, "+"), None)
                .await?;
            entries.reverse();
            if let Some(count) = count {
                entries.truncate(count);
            }
            Ok(Value::Array(entries))
        }
        "xlen" => Ok(n(core.xlen(&key(0)?).await?)),
        "xdel" => Ok(n(core.xdel(&key(0)?, &ids(args, 1, "ids")?).await?)),
        "xtrim" => {
            let o = options(args, 1)?;
            let trim = match (option(o, "maxlen"), option(o, "minid"), option(o, "maxage")) {
                (Some(v), None, None) => StreamTrim::MaxLen(whole(v, "maxlen")? as usize),
                (None, Some(Value::String(id)), None) => StreamTrim::MinId(id.clone()),
                (None, None, Some(v)) => StreamTrim::MaxAge(whole(v, "maxage")?),
                _ => {
                    return Err(bad(
                        "xtrim takes exactly one of { maxlen }, { minid } or { maxage }",
                    ));
                }
            };
            Ok(n(core.xtrim(&key(0)?, &trim).await?))
        }
        "xgroupCreate" => {
            let mkstream = flag(options(args, 3)?, "mkstream")?;
            core.xgroup_create(
                &key(0)?,
                text(args, 1, "group")?,
                optional_text(args, 2, "$", "start ID")?,
                mkstream,
            )
            .await?;
            Ok(Value::Bool(true))
        }
        "xgroupDestroy" => Ok(Value::Bool(
            core.xgroup_destroy(&key(0)?, text(args, 1, "group")?)
                .await?,
        )),
        "xgroupSetId" => {
            core.xgroup_setid(&key(0)?, text(args, 1, "group")?, text(args, 2, "ID")?)
                .await?;
            Ok(Value::Bool(true))
        }
        "xgroupCreateConsumer" => Ok(Value::Bool(
            core.xgroup_createconsumer(
                &key(0)?,
                text(args, 1, "group")?,
                text(args, 2, "consumer")?,
            )
            .await?,
        )),
        "xgroupDelConsumer" => Ok(n(core
            .xgroup_delconsumer(
                &key(0)?,
                text(args, 1, "group")?,
                text(args, 2, "consumer")?,
            )
            .await?)),
        "xreadgroup" => xreadgroup(core, prefix, args).await,
        "xack" => Ok(n(core
            .xack(&key(0)?, text(args, 1, "group")?, &ids(args, 2, "ids")?)
            .await?)),
        "xpending" => {
            let (stream, group) = (key(0)?, text(args, 1, "group")?);
            let o = options(args, 2)?;
            if o.is_empty() {
                let summary = core.xpending_summary(&stream, group).await?;
                let (first, last) = summary
                    .range
                    .map_or((Value::Null, Value::Null), |(a, b)| (s(a), s(b)));
                return Ok(object(vec![
                    ("count", n(summary.count)),
                    ("first", first),
                    ("last", last),
                    (
                        "consumers",
                        Value::Array(
                            summary
                                .consumers
                                .into_iter()
                                .map(|(name, count)| {
                                    object(vec![("name", s(name)), ("pending", n(count))])
                                })
                                .collect(),
                        ),
                    ),
                ]));
            }
            let start = option(o, "start").map_or(Ok("-"), |v| match v {
                Value::String(s) => Ok(s.as_str()),
                _ => Err(bad("start must be a stream ID")),
            })?;
            let end = option(o, "end").map_or(Ok("+"), |v| match v {
                Value::String(s) => Ok(s.as_str()),
                _ => Err(bad("end must be a stream ID")),
            })?;
            let consumer = match option(o, "consumer") {
                None => None,
                Some(Value::String(c)) => Some(c.as_str()),
                Some(_) => return Err(bad("consumer must be a string")),
            };
            let count = number_option(o, "count")?.unwrap_or(100) as usize;
            let entries = core
                .xpending(
                    &stream,
                    group,
                    number_option(o, "idle")?,
                    start,
                    end,
                    count,
                    consumer,
                )
                .await?;
            Ok(Value::Array(
                entries
                    .into_iter()
                    .map(|p| {
                        object(vec![
                            ("id", s(p.id)),
                            ("consumer", s(p.consumer)),
                            ("idle", Value::Number(p.idle as f64)),
                            ("deliveries", Value::Number(p.deliveries as f64)),
                        ])
                    })
                    .collect(),
            ))
        }
        "xclaim" => {
            let o = options(args, 5)?;
            let claim = ClaimOptions {
                idle: number_option(o, "idle")?,
                time: number_option(o, "time")?,
                retry_count: number_option(o, "retryCount")?,
                force: flag(o, "force")?,
                just_id: flag(o, "justId")?,
            };
            let min_idle = whole(arg(args, 3, "minimum idle time")?, "minimum idle time")?;
            Ok(Value::Array(
                core.xclaim(
                    &key(0)?,
                    text(args, 1, "group")?,
                    text(args, 2, "consumer")?,
                    min_idle,
                    &ids(args, 4, "ids")?,
                    &claim,
                )
                .await?,
            ))
        }
        "xautoclaim" => {
            let o = options(args, 5)?;
            let min_idle = whole(arg(args, 3, "minimum idle time")?, "minimum idle time")?;
            let (next, entries, deleted) = core
                .xautoclaim(
                    &key(0)?,
                    text(args, 1, "group")?,
                    text(args, 2, "consumer")?,
                    min_idle,
                    optional_text(args, 4, "0-0", "start ID")?,
                    number_option(o, "count")?.unwrap_or(100) as usize,
                    flag(o, "justId")?,
                )
                .await?;
            Ok(object(vec![
                ("next", s(next)),
                ("entries", Value::Array(entries)),
                (
                    "deleted",
                    Value::Array(deleted.into_iter().map(s).collect()),
                ),
            ]))
        }
        "xinfoGroups" => Ok(Value::Array(
            core.xinfo_groups(&key(0)?)
                .await?
                .into_iter()
                .map(|g| {
                    object(vec![
                        ("name", s(g.name)),
                        ("consumers", n(g.consumers)),
                        ("pending", n(g.pending)),
                        ("lastDeliveredId", s(g.last_delivered)),
                        ("lag", n(g.lag)),
                    ])
                })
                .collect(),
        )),
        _ => Err(bad(format!("Unknown operation: {name}"))),
    }
}

/// `xreadgroup(group, consumer, { stream: id }, { count, noack, block })`:
/// `[{ key, entries }]` for the streams that have entries. With `block` (ms,
/// at most 60 000) and only `>` IDs, it waits for an `xadd` instead of
/// returning an empty list.
async fn xreadgroup<S: Storage>(core: &Core<S>, prefix: &str, args: &[Value]) -> Result<Value> {
    let group = text(args, 0, "group")?;
    let consumer = text(args, 1, "consumer")?;
    let streams: Vec<(String, String)> = match arg(args, 2, "streams")? {
        Value::Object(fields) if !fields.is_empty() => fields
            .iter()
            .map(|(k, v)| match v {
                Value::String(id) => Ok((k.clone(), id.clone())),
                _ => Err(bad("streams must map each stream key to an ID or \">\"")),
            })
            .collect::<Result<_>>()?,
        _ => return Err(bad("streams must be an object: { \"stream\": \">\" }")),
    };
    let o = options(args, 3)?;
    let count = number_option(o, "count")?.map(|c| c as usize);
    let noack = flag(o, "noack")?;
    let block = number_option(o, "block")?;
    if block.is_some_and(|ms| ms > MAX_BLOCK_MS) {
        return Err(bad(format!("block can be at most {MAX_BLOCK_MS} ms")));
    }
    let new_only = streams.iter().all(|(_, id)| id == ">");
    let wait = block.filter(|_| new_only).map(|ms| {
        let keys: Vec<WaitKey> = streams
            .iter()
            .map(|(k, _)| WaitKey::Stream(format!("{prefix}{k}")))
            .collect();
        (
            core.wait_keys(&keys),
            tokio::time::Instant::now() + Duration::from_millis(ms),
        )
    });
    loop {
        let mut results = Vec::new();
        for (name, id) in &streams {
            let entries = core
                .xreadgroup(
                    &format!("{prefix}{name}"),
                    group,
                    consumer,
                    id,
                    count,
                    noack,
                )
                .await?;
            if !entries.is_empty() || id != ">" {
                results.push(object(vec![
                    ("key", s(name.clone())),
                    ("entries", Value::Array(entries)),
                ]));
            }
        }
        let Some((waiter, deadline)) = &wait else {
            return Ok(Value::Array(results));
        };
        if !results.is_empty() || tokio::time::Instant::now() >= *deadline {
            return Ok(Value::Array(results));
        }
        let pause = (*deadline - tokio::time::Instant::now()).min(RECHECK);
        tokio::select! {
            () = waiter.changed() => {}
            () = tokio::time::sleep(pause) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::rpc::call_full as call;
    use ssdb_core::{core::Core, value::Value};
    use ssdb_storage::MemStorage;
    use std::sync::Arc;

    fn j(text: &str) -> Value {
        Value::from_wire(ssdb_core::js_json::parse(text).unwrap())
    }
    async fn op(core: &Core<MemStorage>, id: &str, name: &str, args: &str) -> Value {
        call(core, id, name, j(args))
            .await
            .unwrap_or_else(|e| panic!("{name} {args}: {e}"))
    }
    fn get<'a>(v: &'a Value, k: &str) -> &'a Value {
        match v {
            Value::Object(f) => &f.iter().find(|(n, _)| n == k).unwrap().1,
            _ => panic!("not an object: {v:?}"),
        }
    }
    fn len(v: &Value) -> usize {
        match v {
            Value::Array(a) => a.len(),
            _ => panic!("not an array: {v:?}"),
        }
    }

    #[tokio::test]
    async fn topic_lifecycle_over_the_native_api() {
        let core = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        assert_eq!(
            op(
                &core,
                "app",
                "xgroupCreate",
                r#"["orders","billing","$",{"mkstream":true}]"#
            )
            .await,
            Value::Bool(true)
        );
        let busy = call(&core, "app", "xgroupCreate", j(r#"["orders","billing"]"#))
            .await
            .unwrap_err();
        assert!(busy.to_string().starts_with("BUSYGROUP"), "{busy}");
        for n in 1..=3 {
            op(&core, "app", "xadd", &format!(r#"["orders",{{"n":{n}}}]"#)).await;
        }
        let read = op(
            &core,
            "app",
            "xreadgroup",
            r#"["billing","w1",{"orders":">"},{"count":2}]"#,
        )
        .await;
        assert_eq!(len(&read), 1);
        let first = match &read {
            Value::Array(a) => &a[0],
            _ => unreachable!(),
        };
        assert_eq!(
            get(first, "key"),
            &Value::String("orders".into()),
            "namespace prefix is not shown"
        );
        assert_eq!(len(get(first, "entries")), 2);

        let summary = op(&core, "app", "xpending", r#"["orders","billing"]"#).await;
        assert_eq!(get(&summary, "count"), &Value::Number(2.0));
        let range = op(
            &core,
            "app",
            "xpending",
            r#"["orders","billing",{"consumer":"w1","count":10}]"#,
        )
        .await;
        assert_eq!(len(&range), 2);
        let first_id = match get(
            &match &range {
                Value::Array(a) => a[0].clone(),
                _ => unreachable!(),
            },
            "id",
        ) {
            Value::String(s) => s.clone(),
            _ => unreachable!(),
        };
        assert_eq!(
            op(
                &core,
                "app",
                "xack",
                &format!(r#"["orders","billing",["{first_id}"]]"#)
            )
            .await,
            Value::Number(1.0)
        );

        let claimed = op(
            &core,
            "app",
            "xautoclaim",
            r#"["orders","billing","w2",0,"0-0",{"count":10}]"#,
        )
        .await;
        assert_eq!(len(get(&claimed, "entries")), 1);
        let info = op(&core, "app", "xinfoGroups", r#"["orders"]"#).await;
        assert_eq!(
            get(
                &match &info {
                    Value::Array(a) => a[0].clone(),
                    _ => unreachable!(),
                },
                "lag"
            ),
            &Value::Number(1.0)
        );

        assert_eq!(
            op(&core, "app", "xlen", r#"["orders"]"#).await,
            Value::Number(3.0)
        );
        assert_eq!(
            op(&core, "app", "xtrim", r#"["orders",{"maxlen":1}]"#).await,
            Value::Number(2.0)
        );
        assert!(
            call(
                &core,
                "app",
                "xtrim",
                j(r#"["orders",{"maxlen":1,"maxage":5}]"#)
            )
            .await
            .is_err()
        );

        // Another server ID sees neither the stream nor its group.
        let other = call(
            &core,
            "other",
            "xreadgroup",
            j(r#"["billing","w1",{"orders":">"}]"#),
        )
        .await
        .unwrap_err();
        assert!(other.to_string().starts_with("NOGROUP"), "{other}");
        assert_eq!(
            op(&core, "other", "xlen", r#"["orders"]"#).await,
            Value::Number(0.0)
        );

        assert_eq!(
            op(&core, "app", "xgroupDestroy", r#"["orders","billing"]"#).await,
            Value::Bool(true)
        );
    }

    #[tokio::test]
    async fn blocking_read_wakes_on_xadd_and_limits_apply() {
        let core = Arc::new(
            Core::open(MemStorage::new(), Default::default())
                .await
                .unwrap(),
        );
        op(
            &core,
            "app",
            "xgroupCreate",
            r#"["jobs","g","$",{"mkstream":true}]"#,
        )
        .await;
        let reader = {
            let core = core.clone();
            tokio::spawn(async move {
                let started = std::time::Instant::now();
                let got = call(
                    &core,
                    "app",
                    "xreadgroup",
                    j(r#"["g","c",{"jobs":">"},{"block":5000}]"#),
                )
                .await
                .unwrap();
                (got, started.elapsed())
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        op(&core, "app", "xadd", r#"["jobs",{"task":"x"}]"#).await;
        let (got, waited) = reader.await.unwrap();
        assert_eq!(len(&got), 1);
        assert!(
            waited < std::time::Duration::from_secs(2),
            "woke on the write, not the timeout: {waited:?}"
        );

        let empty = op(
            &core,
            "app",
            "xreadgroup",
            r#"["g","c",{"jobs":">"},{"block":50}]"#,
        )
        .await;
        assert_eq!(len(&empty), 0);
        assert!(
            call(
                &core,
                "app",
                "xreadgroup",
                j(r#"["g","c",{"jobs":">"},{"block":60001}]"#)
            )
            .await
            .is_err()
        );
        assert!(
            call(&core, "app", "xreadgroup", j(r#"["g","c",[]]"#))
                .await
                .is_err()
        );
        assert!(call(&core, "app", "xack", j(r#"["jobs"]"#)).await.is_err());
    }
}
