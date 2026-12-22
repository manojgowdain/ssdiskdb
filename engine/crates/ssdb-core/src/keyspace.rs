//! Keyspace events (Phase 12, step 12.7; design
//! `docs/superpowers/specs/2026-12-22-keyspace-events.md`).
//!
//! Redis-style notifications published on the pub/sub broker. A change to key
//! `k` publishes the event name on `__keyspace@0__:k` (flag `K`) and `k` on
//! `__keyevent@0__:<event>` (flag `E`), inside the key's namespace, so an app
//! only hears about its own keys and sees them without the namespace prefix.
//! Which classes are published is set like Redis' `notify-keyspace-events`
//! (`g$lshzxetdmnA` plus `K`/`E`); empty (the default) publishes nothing.
//!
//! An event is published only when the command wrote something: every write
//! goes through `commit_batch`, which marks the running command as having
//! written (a task-local flag), so a `SET NX` that lost or an `SADD` of an
//! existing member publishes nothing, as in Redis.
use crate::core::{Core, CoreError, Result};
use crate::value::Value;
use ssdb_storage::Storage;
use std::cell::Cell;
use std::future::Future;
use std::sync::atomic::Ordering;

/// `K`: publish on `__keyspace@0__:<key>`.
pub const KEYSPACE: u32 = 1 << 0;
/// `E`: publish on `__keyevent@0__:<event>`.
pub const KEYEVENT: u32 = 1 << 1;
/// `g`: generic (del, expire, rename, persist, copy).
pub const GENERIC: u32 = 1 << 2;
/// `$`: strings.
pub const STRING: u32 = 1 << 3;
/// `l`: lists.
pub const LIST: u32 = 1 << 4;
/// `s`: sets.
pub const SET: u32 = 1 << 5;
/// `h`: hashes.
pub const HASH: u32 = 1 << 6;
/// `z`: sorted sets.
pub const ZSET: u32 = 1 << 7;
/// `x`: expired keys.
pub const EXPIRED: u32 = 1 << 8;
/// `e`: evicted keys (SSDiskDB never evicts; accepted for compatibility).
pub const EVICTED: u32 = 1 << 9;
/// `t`: streams.
pub const STREAM: u32 = 1 << 10;
/// `d`: module types (JSON).
pub const MODULE: u32 = 1 << 11;
/// `m`: key misses (accepted, not published).
pub const MISS: u32 = 1 << 12;
/// `n`: new keys (accepted, not published).
pub const NEW: u32 = 1 << 13;
/// `A`: `g$lshzxetd`.
pub const ALL: u32 =
    GENERIC | STRING | LIST | SET | HASH | ZSET | EXPIRED | EVICTED | STREAM | MODULE;

const LETTERS: [(char, u32); 12] = [
    ('g', GENERIC),
    ('$', STRING),
    ('l', LIST),
    ('s', SET),
    ('h', HASH),
    ('z', ZSET),
    ('x', EXPIRED),
    ('e', EVICTED),
    ('t', STREAM),
    ('d', MODULE),
    ('m', MISS),
    ('n', NEW),
];

/// Parse a `notify-keyspace-events` value.
pub fn parse_flags(text: &str) -> Result<u32> {
    let mut flags = 0;
    for c in text.chars() {
        flags |= match c {
            'A' => ALL,
            'K' => KEYSPACE,
            'E' => KEYEVENT,
            _ => LETTERS
                .iter()
                .find(|(l, _)| *l == c)
                .map(|(_, f)| *f)
                .ok_or_else(|| {
                    CoreError::Type(format!(
                        "Invalid notify-keyspace-events value \"{text}\": unknown flag '{c}' (use K, E and g$lshzxetdmnA)"
                    ))
                })?,
        };
    }
    Ok(flags)
}

/// The canonical text of `flags`, as Redis' `CONFIG GET` shows it.
pub fn flags_to_string(flags: u32) -> String {
    let mut out = String::new();
    if flags & ALL == ALL {
        out.push('A');
    } else {
        for (c, f) in &LETTERS[..10] {
            if flags & f != 0 {
                out.push(*c);
            }
        }
    }
    if flags & KEYSPACE != 0 {
        out.push('K');
    }
    if flags & KEYEVENT != 0 {
        out.push('E');
    }
    for (c, f) in &LETTERS[10..] {
        if flags & f != 0 {
            out.push(*c);
        }
    }
    out
}

tokio::task_local! {
    static WROTE: Cell<bool>;
    static RESP_COMMAND: ();
    /// Events held back until a MULTI/EXEC transaction commits: (channel, payload).
    static HELD: std::cell::RefCell<Vec<(String, Vec<u8>)>>;
}

/// Called by `commit_batch`: the running command wrote something.
pub(crate) fn mark_written() {
    let _ = WROTE.try_with(|w| w.set(true));
}

/// Run `f`, returning its output and whether it wrote anything.
pub async fn tracking_writes<T>(f: impl Future<Output = T>) -> (T, bool) {
    WROTE
        .scope(Cell::new(false), async move {
            let out = f.await;
            (out, WROTE.with(Cell::get))
        })
        .await
}

/// Run a RESP command: the operations it calls publish nothing themselves;
/// the RESP layer publishes the command's own Redis event afterwards.
pub async fn as_resp_command<T>(f: impl Future<Output = T>) -> (T, bool) {
    RESP_COMMAND.scope((), tracking_writes(f)).await
}

/// Run `f` holding back the keyspace events it publishes; returns them.
pub(crate) async fn holding_events<T>(f: impl Future<Output = T>) -> (T, Vec<(String, Vec<u8>)>) {
    HELD.scope(std::cell::RefCell::new(vec![]), async move {
        let out = f.await;
        (out, HELD.with(|h| std::mem::take(&mut *h.borrow_mut())))
    })
    .await
}

fn in_resp_command() -> bool {
    RESP_COMMAND.try_with(|()| ()).is_ok()
}

/// Splits a raw key into (namespace prefix, logical key).
fn split_namespace(raw: &str) -> (&str, &str) {
    let prefix = crate::keys::server_namespace_prefix("");
    if let Some(rest) = raw.strip_prefix(&prefix[..prefix.len() - 1]) {
        if let Some(end) = rest.find(':') {
            let cut = prefix.len() - 1 + end + 1;
            return raw.split_at(cut);
        }
    }
    ("", raw)
}

fn text(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
}
fn texts(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(items)) => items.iter().filter_map(|i| text(Some(i))).collect(),
        Some(Value::String(s)) => vec![s.clone()],
        _ => vec![],
    }
}

/// The events of a native operation that wrote: (class, event, raw key).
/// `existed` lists, for the deleting operations, the keys that existed before.
pub fn native_events(
    op: &str,
    args: &[Value],
    existed: &[String],
) -> Vec<(u32, &'static str, String)> {
    let k0 = || text(args.first()).into_iter();
    let one = |class: u32, event: &'static str| k0().map(|k| (class, event, k)).collect();
    match op {
        "set" | "setnx" | "getset" | "cas" => one(STRING, "set"),
        "mset" | "msetnx" => {
            let keys: Vec<String> = match args.first() {
                Some(Value::Object(fields)) => fields.iter().map(|(k, _)| k.clone()).collect(),
                Some(Value::Array(items)) => items
                    .iter()
                    .filter_map(|i| match i {
                        Value::Array(pair) => text(pair.first()),
                        Value::Object(f) => {
                            text(f.iter().find(|(n, _)| n == "key").map(|(_, v)| v))
                        }
                        _ => None,
                    })
                    .collect(),
                _ => vec![],
            };
            keys.into_iter().map(|k| (STRING, "set", k)).collect()
        }
        "append" => one(STRING, "append"),
        "incr" | "incrby" | "decr" | "decrby" => one(STRING, "incrby"),
        "setbit" => one(STRING, "setbit"),
        "bitop" => text(args.get(1))
            .into_iter()
            .map(|k| (STRING, "set", k))
            .collect(),
        "pfadd" | "pfmerge" => one(STRING, "pfadd"),
        "del" | "unlink" | "mdelete" => existed
            .iter()
            .map(|k| (GENERIC, "del", k.clone()))
            .collect(),
        "expire" | "pexpire" | "expireat" => one(GENERIC, "expire"),
        "persist" => one(GENERIC, "persist"),
        "rename" | "renamenx" => {
            let mut out: Vec<_> = k0().map(|k| (GENERIC, "rename_from", k)).collect();
            out.extend(text(args.get(1)).map(|k| (GENERIC, "rename_to", k)));
            out
        }
        "lpush" => one(LIST, "lpush"),
        "rpush" => one(LIST, "rpush"),
        "lpop" => one(LIST, "lpop"),
        "rpop" => one(LIST, "rpop"),
        "sadd" => one(SET, "sadd"),
        "srem" => one(SET, "srem"),
        "hset" | "hmset" => one(HASH, "hset"),
        "hdel" => one(HASH, "hdel"),
        "hincrby" => one(HASH, "hincrby"),
        "zset" | "geoadd" => one(ZSET, "zadd"),
        "zincrby" => one(ZSET, "zincr"),
        "zrem" | "zdel" => one(ZSET, "zrem"),
        "zremrangebyscore" => one(ZSET, "zremrangebyscore"),
        "xadd" => one(STREAM, "xadd"),
        "jsonset" => one(MODULE, "json.set"),
        "jsondel" => one(MODULE, "json.del"),
        _ => vec![],
    }
}

/// Native operations whose result counts what changed: 0 publishes nothing
/// (some of them rewrite their record even when nothing changed).
pub const NATIVE_COUNTS: &[&str] = &[
    "set",
    "setnx",
    "msetnx",
    "sadd",
    "srem",
    "zrem",
    "zdel",
    "hdel",
    "pfadd",
    "zremrangebyscore",
    "geoadd",
    "lpush",
    "rpush",
];
/// RESP commands whose integer reply counts what changed: 0 publishes nothing.
pub const RESP_COUNTS: &[&str] = &[
    "SETNX",
    "MSETNX",
    "SADD",
    "SREM",
    "SMOVE",
    "ZREM",
    "ZREMRANGEBYSCORE",
    "ZREMRANGEBYRANK",
    "ZREMRANGEBYLEX",
    "HDEL",
    "HSETNX",
    "PFADD",
    "EXPIRE",
    "PEXPIRE",
    "EXPIREAT",
    "PEXPIREAT",
    "PERSIST",
    "RENAMENX",
    "COPY",
    "LREM",
    "LINSERT",
    "XDEL",
    "XTRIM",
    "LPUSHX",
    "RPUSHX",
    "GEOADD",
    "SINTERSTORE",
    "SUNIONSTORE",
    "SDIFFSTORE",
];

/// The keys a deleting native operation names (checked for existence first).
pub fn native_deleted_keys(op: &str, args: &[Value]) -> Vec<String> {
    match op {
        "del" | "unlink" => text(args.first()).into_iter().collect(),
        "mdelete" => texts(args.first()),
        _ => vec![],
    }
}

/// The events of a RESP command that wrote: (class, event, logical key).
/// `existed` lists, for `DEL`/`UNLINK`, the keys that existed before.
pub fn resp_events(
    command: &str,
    args: &[Vec<u8>],
    existed: &[String],
) -> Vec<(u32, String, String)> {
    let key = |i: usize| args.get(i).map(|k| String::from_utf8_lossy(k).into_owned());
    let upper = |i: usize| key(i).map(|s| s.to_ascii_uppercase()).unwrap_or_default();
    let lower = command.to_ascii_lowercase();
    let at = |class: u32, event: &str, i: usize| -> Vec<(u32, String, String)> {
        key(i)
            .map(|k| (class, event.to_string(), k))
            .into_iter()
            .collect()
    };
    match command {
        "SET" | "SETEX" | "PSETEX" | "SETNX" | "GETSET" => at(STRING, "set", 0),
        "MSET" | "MSETNX" => (0..args.len())
            .step_by(2)
            .flat_map(|i| at(STRING, "set", i))
            .collect(),
        "APPEND" | "SETRANGE" | "INCRBYFLOAT" | "SETBIT" => at(STRING, &lower, 0),
        "INCR" | "INCRBY" | "DECR" | "DECRBY" => at(STRING, "incrby", 0),
        "BITOP" => at(STRING, "set", 1),
        "PFADD" | "PFMERGE" => at(STRING, "pfadd", 0),
        "DEL" | "UNLINK" => existed
            .iter()
            .map(|k| (GENERIC, "del".into(), k.clone()))
            .collect(),
        "GETDEL" => at(GENERIC, "del", 0),
        "EXPIRE" | "PEXPIRE" | "EXPIREAT" | "PEXPIREAT" => at(GENERIC, "expire", 0),
        "PERSIST" => at(GENERIC, "persist", 0),
        "GETEX" => {
            let words: Vec<String> = (1..args.len()).map(upper).collect();
            if words.iter().any(|w| w == "PERSIST") {
                at(GENERIC, "persist", 0)
            } else if words
                .iter()
                .any(|w| matches!(w.as_str(), "EX" | "PX" | "EXAT" | "PXAT"))
            {
                at(GENERIC, "expire", 0)
            } else {
                vec![]
            }
        }
        "RENAME" | "RENAMENX" => {
            let mut out = at(GENERIC, "rename_from", 0);
            out.extend(at(GENERIC, "rename_to", 1));
            out
        }
        "COPY" => at(GENERIC, "copy_to", 1),
        "LPUSH" | "RPUSH" | "LPUSHX" | "RPUSHX" | "LPOP" | "RPOP" | "LSET" | "LINSERT"
        | "LTRIM" | "LREM" => at(LIST, &lower, 0),
        "RPOPLPUSH" => {
            let mut out = at(LIST, "rpop", 0);
            out.extend(at(LIST, "lpush", 1));
            out
        }
        "LMOVE" => {
            let mut out = at(LIST, if upper(2) == "LEFT" { "lpop" } else { "rpop" }, 0);
            out.extend(at(
                LIST,
                if upper(3) == "LEFT" { "lpush" } else { "rpush" },
                1,
            ));
            out
        }
        "SADD" | "SREM" | "SPOP" | "SINTERSTORE" | "SUNIONSTORE" | "SDIFFSTORE" => {
            at(SET, &lower, 0)
        }
        "SMOVE" => {
            let mut out = at(SET, "srem", 0);
            out.extend(at(SET, "sadd", 1));
            out
        }
        "HSET" | "HMSET" | "HSETNX" => at(HASH, "hset", 0),
        "HDEL" | "HINCRBY" | "HINCRBYFLOAT" => at(HASH, &lower, 0),
        "ZADD" => {
            let incr = (1..args.len()).any(|i| upper(i) == "INCR");
            at(ZSET, if incr { "zincr" } else { "zadd" }, 0)
        }
        "GEOADD" => at(ZSET, "zadd", 0),
        "ZINCRBY" => at(ZSET, "zincr", 0),
        "ZREM" | "ZPOPMIN" | "ZPOPMAX" | "ZREMRANGEBYSCORE" | "ZREMRANGEBYRANK"
        | "ZREMRANGEBYLEX" | "ZINTERSTORE" | "ZUNIONSTORE" | "ZDIFFSTORE" => at(ZSET, &lower, 0),
        "XADD" | "XDEL" | "XTRIM" => at(STREAM, &lower, 0),
        "XGROUP" => {
            let event = match upper(0).as_str() {
                "CREATE" => "xgroup-create",
                "DESTROY" => "xgroup-destroy",
                "CREATECONSUMER" => "xgroup-createconsumer",
                "DELCONSUMER" => "xgroup-delconsumer",
                "SETID" => "xgroup-setid",
                _ => return vec![],
            };
            at(STREAM, event, 1)
        }
        "JSON.SET" => at(MODULE, "json.set", 0),
        "JSON.DEL" => at(MODULE, "json.del", 0),
        _ => vec![],
    }
}

impl<S: Storage> Core<S> {
    /// Set which keyspace events are published (`notify-keyspace-events`).
    pub fn set_keyspace_events(&self, text: &str) -> Result<()> {
        self.keyspace_flags
            .store(parse_flags(text)?, Ordering::Relaxed);
        Ok(())
    }

    /// The current `notify-keyspace-events` value.
    pub fn keyspace_events(&self) -> String {
        flags_to_string(self.keyspace_flags.load(Ordering::Relaxed))
    }

    /// Whether any keyspace event would be published.
    pub fn keyspace_enabled(&self) -> bool {
        let f = self.keyspace_flags.load(Ordering::Relaxed);
        f & (KEYSPACE | KEYEVENT) != 0 && f & ALL != 0
    }

    /// Publish one event for a raw (namespaced) key, if its class is enabled.
    pub fn notify_keyspace(&self, class: u32, event: &str, raw_key: &str) {
        let flags = self.keyspace_flags.load(Ordering::Relaxed);
        if flags & class == 0 {
            return;
        }
        let (namespace, key) = split_namespace(raw_key);
        let mut out = vec![];
        if flags & KEYSPACE != 0 {
            out.push((
                format!("{namespace}__keyspace@0__:{key}"),
                event.as_bytes().to_vec(),
            ));
        }
        if flags & KEYEVENT != 0 {
            out.push((
                format!("{namespace}__keyevent@0__:{event}"),
                key.as_bytes().to_vec(),
            ));
        }
        let held = HELD
            .try_with(|h| h.borrow_mut().extend(out.iter().cloned()))
            .is_ok();
        if !held {
            for (channel, payload) in out {
                self.publish_message(&channel, payload, None);
            }
        }
    }

    /// Run a native operation and publish its events (unless it runs inside
    /// a RESP command, which publishes its own).
    pub(crate) async fn with_native_events(
        &self,
        op: &str,
        args: &[Value],
        run: impl Future<Output = Result<Value>>,
    ) -> Result<Value> {
        if !self.keyspace_enabled() || in_resp_command() {
            return run.await;
        }
        let mut existed = vec![];
        for key in native_deleted_keys(op, args) {
            if self.exists(&key).await? {
                existed.push(key);
            }
        }
        let (result, wrote) = tracking_writes(run).await;
        let unchanged = matches!(&result, Ok(Value::Number(n)) if *n <= 0.0 && NATIVE_COUNTS.contains(&op))
            || matches!(&result, Ok(Value::Bool(false)));
        if wrote && !unchanged && result.is_ok() {
            for (class, event, key) in native_events(op, args, &existed) {
                self.notify_keyspace(class, event, &key);
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dispatch::dispatch;
    use crate::pubsub::Pattern;
    use ssdb_storage::MemStorage;

    #[test]
    fn flags_round_trip_like_redis() {
        assert_eq!(flags_to_string(parse_flags("KEA").unwrap()), "AKE");
        assert_eq!(flags_to_string(parse_flags("Kg$").unwrap()), "g$K");
        assert_eq!(flags_to_string(parse_flags("").unwrap()), "");
        assert!(parse_flags("KQ").is_err());
        assert_eq!(
            split_namespace("client:app:user:1"),
            ("client:app:", "user:1")
        );
        assert_eq!(split_namespace("plain"), ("", "plain"));
    }

    fn s(t: &str) -> Value {
        Value::String(t.into())
    }

    #[tokio::test]
    async fn native_writes_publish_in_their_namespace() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let mut space = db.listen("client:app:", vec![Pattern::Glob("__key*@0__:*".into())]);
        // Off by default.
        dispatch(&db, "set", &[s("client:app:a"), s("1")])
            .await
            .unwrap();
        db.set_keyspace_events("KEA").unwrap();
        dispatch(&db, "set", &[s("client:app:a"), s("2")])
            .await
            .unwrap();
        dispatch(&db, "set", &[s("client:other:a"), s("2")])
            .await
            .unwrap();
        let nx = Value::Object(vec![("nx".into(), Value::Bool(true))]);
        dispatch(&db, "set", &[s("client:app:a"), s("3"), nx])
            .await
            .unwrap(); // lost: no event
        dispatch(
            &db,
            "sadd",
            &[s("client:app:s"), Value::Array(vec![s("m")])],
        )
        .await
        .unwrap();
        dispatch(
            &db,
            "sadd",
            &[s("client:app:s"), Value::Array(vec![s("m")])],
        )
        .await
        .unwrap(); // no change
        dispatch(
            &db,
            "mdelete",
            &[Value::Array(vec![s("client:app:a"), s("client:app:none")])],
        )
        .await
        .unwrap();
        let mut got = vec![];
        while let Ok(Some(m)) =
            tokio::time::timeout(std::time::Duration::from_millis(50), space.recv()).await
        {
            got.push(format!(
                "{} {}",
                m.channel,
                String::from_utf8_lossy(&m.payload)
            ));
        }
        assert_eq!(
            got,
            [
                "__keyspace@0__:a set",
                "__keyevent@0__:set a",
                "__keyspace@0__:s sadd",
                "__keyevent@0__:sadd s",
                "__keyspace@0__:a del",
                "__keyevent@0__:del a",
            ]
        );
    }

    #[tokio::test]
    async fn expired_keys_publish_expired() {
        let clock = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(1_000_000));
        let c = clock.clone();
        let options = crate::core::CoreOptions {
            clock: std::sync::Arc::new(move || c.load(Ordering::SeqCst)),
            ..Default::default()
        };
        let db = Core::open(MemStorage::new(), options).await.unwrap();
        db.set_keyspace_events("Ex").unwrap();
        let mut events = db.listen("", vec![Pattern::Glob("__keyevent@0__:expired".into())]);
        let ttl = Value::Object(vec![("ttl".into(), Value::Number(10.0))]);
        dispatch(&db, "set", &[s("lazy"), s("v"), ttl.clone()])
            .await
            .unwrap();
        dispatch(&db, "set", &[s("swept"), s("v"), ttl])
            .await
            .unwrap();
        clock.fetch_add(20, Ordering::SeqCst);
        assert_eq!(
            dispatch(&db, "get", &[s("lazy")]).await.unwrap(),
            Value::Undefined
        );
        db.sweep_expired(100).await.unwrap();
        let a = events.recv().await.unwrap();
        let b = events.recv().await.unwrap();
        assert_eq!(
            (a.payload, b.payload),
            (b"lazy".to_vec(), b"swept".to_vec())
        );
    }
}
