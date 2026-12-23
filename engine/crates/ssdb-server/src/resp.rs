//! RESP2/RESP3 compatibility listener.
use crate::{auth::AuthStore, config::Config};
use sha2::{Digest, Sha256};
use ssdb_core::{core::Core, value::Value};
use ssdb_storage::LevelStorage;
use std::{
    io,
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpListener,
    sync::watch,
};

mod data_commands;
mod gate;

const MAX_REQUEST: usize = 16 * 1024 * 1024;
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug)]
enum Reply {
    Simple(String),
    Error(String),
    Integer(i64),
    Bulk(Option<Vec<u8>>),
    Array(Vec<Reply>),
    Map(Vec<(Reply, Reply)>),
    Set(Vec<Reply>),
    Double(f64),
    NullArray,
    Many(Vec<Reply>),
    Push(Vec<Reply>),
}
/// The error codes a reply can start with; any other message is an `ERR`.
const ERROR_CODES: [&str; 10] = [
    "ERR ",
    "NOAUTH ",
    "WRONGPASS ",
    "NOPROTO ",
    "WRONGTYPE ",
    "READONLY ",
    "NOPERM ",
    "EXECABORT ",
    "NOGROUP ",
    "BUSYGROUP ",
];
impl Reply {
    /// The code of an error reply, without its message.
    fn error_code(&self) -> Option<String> {
        let Self::Error(message) = self else {
            return None;
        };
        let code = ERROR_CODES.iter().find(|p| message.starts_with(*p));
        Some(code.unwrap_or(&"ERR ").trim_end().to_owned())
    }
    fn bulk(s: impl Into<Vec<u8>>) -> Self {
        Self::Bulk(Some(s.into()))
    }
    fn ok() -> Self {
        Self::Simple("OK".into())
    }
    fn error(s: impl Into<String>) -> Self {
        Self::Error(s.into())
    }
    fn encode(&self, protocol: u8, output: &mut Vec<u8>) {
        macro_rules! header {
            ($tag:expr,$n:expr) => {
                output.extend_from_slice(format!("{}{}\r\n", $tag, $n).as_bytes())
            };
        }
        match self {
            Self::Simple(s) => header!("+", s),
            Self::Error(s) => {
                let s = s.replace(['\r', '\n'], " ");
                let code = if ERROR_CODES.iter().any(|p| s.starts_with(p)) {
                    ""
                } else {
                    "ERR "
                };
                header!("-", format!("{code}{s}"));
            }
            Self::Integer(n) => header!(":", n),
            Self::Bulk(None) => {
                if protocol == 3 {
                    output.extend_from_slice(b"_\r\n")
                } else {
                    output.extend_from_slice(b"$-1\r\n")
                }
            }
            Self::Bulk(Some(b)) => {
                header!("$", b.len());
                output.extend_from_slice(b);
                output.extend_from_slice(b"\r\n");
            }
            Self::Array(items) => {
                header!("*", items.len());
                for item in items {
                    item.encode(protocol, output);
                }
            }
            Self::Set(items) => {
                header!(if protocol == 3 { "~" } else { "*" }, items.len());
                for item in items {
                    item.encode(protocol, output);
                }
            }
            Self::Double(n) => {
                if protocol == 3 {
                    header!(",", n);
                } else {
                    Self::bulk(n.to_string()).encode(protocol, output);
                }
            }
            Self::NullArray => {
                output.extend_from_slice(if protocol == 3 { b"_\r\n" } else { b"*-1\r\n" })
            }
            Self::Many(items) => {
                for item in items {
                    item.encode(protocol, output);
                }
            }
            Self::Push(items) => {
                header!(if protocol == 3 { ">" } else { "*" }, items.len());
                for item in items {
                    item.encode(protocol, output);
                }
            }
            Self::Map(entries) => {
                if protocol == 3 {
                    header!("%", entries.len());
                } else {
                    header!("*", entries.len() * 2);
                }
                for (k, v) in entries {
                    k.encode(protocol, output);
                    v.encode(protocol, output);
                }
            }
        }
    }
}
type Command = Vec<Vec<u8>>;
fn line(bytes: &[u8], start: usize) -> Option<(usize, &[u8])> {
    bytes
        .get(start..)?
        .windows(2)
        .position(|p| p == b"\r\n")
        .map(|n| (start + n + 2, &bytes[start..start + n]))
}
fn number(bytes: &[u8], limit: usize) -> Result<usize, &'static str> {
    if bytes.is_empty()
        || !bytes.iter().all(u8::is_ascii_digit)
        || (bytes.len() > 1 && bytes[0] == b'0')
    {
        return Err("invalid RESP length");
    }
    std::str::from_utf8(bytes)
        .unwrap()
        .parse::<usize>()
        .ok()
        .filter(|n| *n <= limit)
        .ok_or("invalid RESP length")
}
fn parse(bytes: &[u8]) -> Result<Option<(Command, usize)>, &'static str> {
    if bytes.is_empty() {
        return Ok(None);
    }
    if bytes[0] != b'*' {
        let Some(end) = bytes.iter().position(|b| *b == b'\n') else {
            if bytes.len() > 65536 {
                return Err("Protocol error: too big inline request");
            }
            return Ok(None);
        };
        let parts = bytes[..end]
            .split(|b| b.is_ascii_whitespace())
            .filter(|b| !b.is_empty())
            .map(|b| b.to_vec())
            .collect::<Vec<_>>();
        if parts
            .first()
            .is_some_and(|s| s.eq_ignore_ascii_case(b"POST") || s.eq_ignore_ascii_case(b"HOST:"))
            || parts.len() == 3 && parts[2].starts_with(b"HTTP/")
        {
            return Err("Protocol error: HTTP request");
        }
        return Ok(Some((parts, end + 1)));
    }
    let Some((mut at, count)) = line(bytes, 1) else {
        return Ok(None);
    };
    let count = number(count, 1024 * 1024)?;
    if bytes.len().saturating_sub(at) < count * 6 {
        return Ok(None);
    }
    let mut command = Vec::with_capacity(count);
    for _ in 0..count {
        if bytes.get(at) != Some(&b'$') {
            return Err("expected RESP bulk string");
        }
        let Some((start, len)) = line(bytes, at + 1) else {
            return Ok(None);
        };
        let len = number(len, MAX_REQUEST)?;
        let end = start + len;
        if end + 2 > MAX_REQUEST {
            return Err("request exceeds maximum size");
        }
        if end + 2 > bytes.len() {
            return Ok(None);
        }
        if &bytes[end..end + 2] != b"\r\n" {
            return Err("invalid RESP bulk string terminator");
        }
        command.push(bytes[start..end].to_vec());
        at = end + 2;
    }
    Ok(Some((command, at)))
}
/// Redis commands that only read (the scopes' `read` permission).
const READ_COMMANDS: &[&str] = &[
    "BITCOUNT",
    "DBSIZE",
    "EXISTS",
    "EXPIRETIME",
    "GEODIST",
    "GEOPOS",
    "GEOSEARCH",
    "GET",
    "GETBIT",
    "GETRANGE",
    "HEXISTS",
    "HGET",
    "HGETALL",
    "HKEYS",
    "HLEN",
    "HMGET",
    "HRANDFIELD",
    "HSCAN",
    "HSTRLEN",
    "HVALS",
    "KEYS",
    "LINDEX",
    "LLEN",
    "LPOS",
    "LRANGE",
    "MGET",
    "PEXPIRETIME",
    "PFCOUNT",
    "PTTL",
    "RANDOMKEY",
    "SCAN",
    "SCARD",
    "SDIFF",
    "SINTER",
    "SINTERCARD",
    "SISMEMBER",
    "SMEMBERS",
    "SMISMEMBER",
    "SRANDMEMBER",
    "SSCAN",
    "STRLEN",
    "SUNION",
    "TOUCH",
    "TTL",
    "TYPE",
    "WATCH",
    "XINFO",
    "XLEN",
    "XPENDING",
    "XRANGE",
    "XREAD",
    "XREVRANGE",
    "ZCARD",
    "ZCOUNT",
    "ZLEXCOUNT",
    "ZMSCORE",
    "ZRANDMEMBER",
    "ZRANGE",
    "ZRANGEBYLEX",
    "ZRANGEBYSCORE",
    "ZRANK",
    "ZREVRANGE",
    "ZREVRANGEBYSCORE",
    "ZREVRANK",
    "ZSCAN",
    "ZSCORE",
];
/// Commands about the connection or the server, not data: no permission needed.
const CONNECTION_COMMANDS: &[&str] = &[
    "AUTH",
    "CLIENT",
    "COMMAND",
    "CONFIG",
    "DISCARD",
    "ECHO",
    "EXEC",
    "HELLO",
    "INFO",
    "MULTI",
    "PING",
    "PUBSUB",
    "PUNSUBSCRIBE",
    "QUIT",
    "RESET",
    "SELECT",
    "TIME",
    "UNSUBSCRIBE",
    "UNWATCH",
];
/// Whether a signed-in key's scopes allow a command (step 13.2). Key
/// patterns are checked where each key is read (`scoped`, `rpc::call`).
fn permitted(rules: &crate::access::Rules, name: &str) -> Result<(), ssdb_core::core::CoreError> {
    if rules.is_full() || CONNECTION_COMMANDS.contains(&name) {
        return Ok(());
    }
    match name {
        "PUBLISH" => return rules.check_publish(),
        "SUBSCRIBE" | "PSUBSCRIBE" => return rules.check_subscribe(),
        "KEYS" | "SCAN" | "DBSIZE" | "RANDOMKEY" | "FLUSHDB" | "FLUSHALL" => {
            rules.check_whole_namespace(&name.to_lowercase())?
        }
        _ => {}
    }
    rules.check_operation(&name.to_lowercase(), READ_COMMANDS.contains(&name))
}
struct Context {
    id: u64,
    protocol: u8,
    authenticated: bool,
    name: Option<String>,
    lib_name: String,
    lib_version: String,
    identity: Option<(String, String)>,
    /// The signed-in key's scopes (step 13.2); full for the default user.
    rules: crate::access::Rules,
    /// Set when this command is over the key's request limit (step 13.4).
    throttled: Option<u64>,
    ip: SocketAddr,
    queued: Option<Vec<Command>>,
    queue_failed: bool,
    watched: std::collections::HashMap<String, Vec<(String, ssdb_core::core::Record)>>,
    subscriptions: std::collections::HashMap<(bool, String), tokio::task::JoinHandle<()>>,
    events: tokio::sync::mpsc::Sender<Reply>,
    /// Set when a subscription fell behind: the connection closes, like Redis'
    /// `client-output-buffer-limit pubsub`.
    closing: Arc<watch::Sender<bool>>,
}
impl Context {
    fn clear_subscriptions(&mut self) {
        for (_, task) in self.subscriptions.drain() {
            task.abort();
        }
    }
    fn channel_prefix(&self) -> String {
        self.identity.as_ref().map_or(String::new(), |(id, _)| {
            ssdb_core::keys::server_namespace_prefix(id)
        })
    }
}
impl Drop for Context {
    fn drop(&mut self) {
        self.clear_subscriptions();
    }
}
#[derive(Default)]
struct ScanCursors {
    last: u64,
    positions: std::collections::BTreeMap<u64, (String, String)>,
}
impl ScanCursors {
    fn save(&mut self, prefix: String, position: String) -> String {
        if position == "0" {
            return position;
        }
        self.last += 1;
        self.positions.insert(self.last, (prefix, position));
        if self.positions.len() > 10_000 {
            self.positions.pop_first();
        }
        self.last.to_string()
    }
    fn position(&self, prefix: &str, id: &str) -> Option<String> {
        if id == "0" {
            return Some("0".into());
        }
        let (owner, position) = self.positions.get(&id.parse::<u64>().ok()?)?;
        (owner == prefix).then(|| position.clone())
    }
}
#[derive(Clone)]
struct Server {
    core: Arc<Core<LevelStorage>>,
    auth: Arc<AuthStore>,
    password: Option<Arc<str>>,
    gate: Arc<gate::Gate>,
    cursors: Arc<std::sync::Mutex<ScanCursors>>,
}
impl Server {
    fn sign_in(&self, ctx: &mut Context, user: &str, secret: &str) -> bool {
        if user != "default" {
            if let Ok(Some(caller)) =
                self.auth
                    .authorize(&ctx.ip.ip().to_string(), Some(user), secret)
            {
                ctx.authenticated = true;
                ctx.identity = Some((caller.id, secret.into()));
                ctx.rules = caller.rules;
                ctx.throttled = None;
                return true;
            }
            return false;
        }
        let valid = self.password.as_ref().is_some_and(|p| {
            bool::from(Sha256::digest(p.as_bytes()).ct_eq(&Sha256::digest(secret.as_bytes())))
        });
        if valid {
            ctx.authenticated = true;
            ctx.identity = None;
            ctx.rules = crate::access::Rules::full();
        }
        valid
    }
    async fn data(
        &self,
        ctx: &Context,
        name: &str,
        args: Vec<Value>,
    ) -> Result<Value, ssdb_core::core::CoreError> {
        if let Some((id, _)) = &ctx.identity {
            let caller = crate::access::Caller {
                id: id.clone(),
                rules: ctx.rules.clone(),
                // Counted once per command, at the gate.
                throttled: None,
            };
            crate::rpc::call(&self.core, &caller, name, Value::Array(args)).await
        } else {
            let work = ssdb_core::dispatch::dispatch(&self.core, name, &args);
            crate::trace::operation(name, None, work).await
        }
    }
    /// Run a data command and publish its keyspace events (step 12.7): the
    /// operations it calls stay quiet, the command publishes its own Redis
    /// event names, and only when it wrote something.
    async fn command_with_events(
        &self,
        ctx: &mut Context,
        name: &str,
        args: &[Vec<u8>],
    ) -> Result<Reply, ssdb_core::core::CoreError> {
        if !self.core.keyspace_enabled() {
            return self.data_command(ctx, name, args).await;
        }
        let scope = |key: &str| match &ctx.identity {
            Some((id, _)) => crate::scope::Scope::new(id).key(key),
            None => key.to_string(),
        };
        let mut existed = vec![];
        if matches!(name, "DEL" | "UNLINK") {
            for key in args {
                let key = String::from_utf8_lossy(key).into_owned();
                if self.core.exists(&scope(&key)).await? {
                    existed.push(key);
                }
            }
        }
        let scoped: Vec<(u32, String, String)> =
            ssdb_core::keyspace::resp_events(name, args, &existed)
                .into_iter()
                .map(|(class, event, key)| (class, event, scope(&key)))
                .collect();
        let (result, wrote) =
            ssdb_core::keyspace::as_resp_command(self.data_command(ctx, name, args)).await;
        let unchanged = matches!(&result, Ok(Reply::Integer(n)) if *n <= 0)
            && ssdb_core::keyspace::RESP_COUNTS.contains(&name);
        if wrote && !unchanged && result.is_ok() {
            for (class, event, key) in scoped {
                self.core.notify_keyspace(class, &event, &key);
            }
        }
        result
    }
    /// Waits until this data command may run (see [`gate`]).
    async fn pass(&self, ctx: &Context, name: &str, args: &[Vec<u8>]) -> gate::Pass<'_> {
        match gate::keys(name, args) {
            Some(keys) => {
                let keys: Vec<String> = keys
                    .into_iter()
                    .map(|key| {
                        let key = String::from_utf8_lossy(key);
                        match &ctx.identity {
                            Some((id, _)) => crate::scope::Scope::new(id).key(&key),
                            None => key.into_owned(),
                        }
                    })
                    .collect();
                self.gate.keys(&keys, READ_COMMANDS.contains(&name)).await
            }
            None => self.gate.alone().await,
        }
    }
    /// `Some(reply)` when a watched key changed (null array) or cannot be read.
    async fn watch_broken(
        &self,
        watched: &std::collections::HashMap<String, Vec<(String, ssdb_core::core::Record)>>,
    ) -> Option<Reply> {
        for (key, old) in watched {
            match self.core.fingerprint(key).await {
                Ok(now) if now == *old => {}
                Ok(_) => return Some(Reply::NullArray),
                Err(e) => return Some(Reply::error(e.message())),
            }
        }
        None
    }
    /// Run a command, in a span when tracing is on (step 13.6). Connection
    /// housekeeping (PING, AUTH, ...) and queued commands get no span.
    async fn execute(&self, ctx: &mut Context, command: &Command) -> Reply {
        if crate::trace::enabled() {
            let name = command
                .first()
                .map(|v| String::from_utf8_lossy(v).to_uppercase())
                .unwrap_or_default();
            let housekeeping = matches!(
                name.as_str(),
                "AUTH"
                    | "CLIENT"
                    | "COMMAND"
                    | "CONFIG"
                    | "DISCARD"
                    | "ECHO"
                    | "HELLO"
                    | "INFO"
                    | "MULTI"
                    | "PING"
                    | "PSUBSCRIBE"
                    | "PUBSUB"
                    | "PUNSUBSCRIBE"
                    | "QUIT"
                    | "RESET"
                    | "SELECT"
                    | "SUBSCRIBE"
                    | "TIME"
                    | "UNSUBSCRIBE"
                    | "UNWATCH"
                    | "WATCH"
            );
            let traced = name == "EXEC"
                || (ctx.queued.is_none()
                    && !housekeeping
                    && (name == "PUBLISH" || data_commands::bounds(&name).is_some()));
            if traced {
                let work = Box::pin(self.execute_command(ctx, command));
                return crate::trace::command(&name, work, Reply::error_code).await;
            }
        }
        self.execute_command(ctx, command).await
    }
    async fn execute_command(&self, ctx: &mut Context, command: &Command) -> Reply {
        let Some(name) = command
            .first()
            .map(|v| String::from_utf8_lossy(v).to_uppercase())
        else {
            return Reply::error("empty command");
        };
        let args = &command[1..];
        let text = |i: usize| {
            args.get(i)
                .and_then(|v| std::str::from_utf8(v).ok())
                .unwrap_or("")
        };
        let wrong = || {
            Reply::error(format!(
                "wrong number of arguments for '{}' command",
                name.to_lowercase()
            ))
        };
        let bad_password =
            || Reply::error("WRONGPASS invalid username-password pair or user is disabled.");
        if let Some((id, secret)) = &ctx.identity {
            // Checked on every command: a blocked key, a new key or new scopes
            // apply to open connections too.
            match self
                .auth
                .authorize(&ctx.ip.ip().to_string(), Some(id), secret)
            {
                Ok(Some(caller)) if caller.id == *id => {
                    ctx.rules = caller.rules;
                    ctx.throttled = caller.throttled;
                }
                _ => {
                    ctx.authenticated = false;
                    ctx.identity = None;
                    ctx.rules = crate::access::Rules::full();
                    ctx.throttled = None;
                    ctx.clear_subscriptions();
                }
            }
        }
        if !ctx.authenticated && !matches!(name.as_str(), "AUTH" | "HELLO" | "QUIT" | "RESET") {
            return Reply::error("NOAUTH Authentication required.");
        }
        if ctx.identity.is_some() {
            let over = ctx
                .throttled
                .filter(|_| !matches!(name.as_str(), "QUIT" | "RESET"));
            if let Err(e) = over
                .map_or(Ok(()), |ms| Err(ssdb_core::core::CoreError::Limited(ms)))
                .and_then(|()| permitted(&ctx.rules, &name))
            {
                if ctx.queued.is_some() {
                    ctx.queue_failed = true;
                }
                return Reply::error(e.message());
            }
        }
        if ctx.protocol == 2
            && !ctx.subscriptions.is_empty()
            && !matches!(
                name.as_str(),
                "SUBSCRIBE"
                    | "PSUBSCRIBE"
                    | "UNSUBSCRIBE"
                    | "PUNSUBSCRIBE"
                    | "PING"
                    | "QUIT"
                    | "RESET"
            )
        {
            return Reply::error(format!(
                "Can't execute '{}': only (P)SUBSCRIBE / (P)UNSUBSCRIBE / PING / QUIT / RESET are allowed in this context",
                name.to_lowercase()
            ));
        }
        if let Some(queued) = ctx.queued.as_mut().filter(|_| {
            !matches!(
                name.as_str(),
                "MULTI" | "EXEC" | "DISCARD" | "QUIT" | "RESET"
            )
        }) {
            if matches!(
                name.as_str(),
                "AUTH"
                    | "HELLO"
                    | "SUBSCRIBE"
                    | "PSUBSCRIBE"
                    | "UNSUBSCRIBE"
                    | "PUNSUBSCRIBE"
                    | "WATCH"
            ) {
                ctx.queue_failed = true;
                return Reply::error("Command not allowed inside a transaction");
            }
            if let Some((min, max)) = data_commands::bounds(&name) {
                if args.len() < min || max.is_some_and(|m| args.len() > m) {
                    ctx.queue_failed = true;
                    return wrong();
                }
            } else {
                ctx.queue_failed = true;
                return Reply::error(format!("unknown command '{}'", name.to_lowercase()));
            }
            queued.push(command.clone());
            return Reply::Simple("QUEUED".into());
        }
        match name.as_str() {
            "SUBSCRIBE" | "PSUBSCRIBE" | "UNSUBSCRIBE" | "PUNSUBSCRIBE" => {
                let pattern = name.starts_with('P');
                let removing = name.ends_with("UNSUBSCRIBE");
                if !removing && args.is_empty() {
                    return wrong();
                }
                let prefix = ctx.channel_prefix();
                let names = if removing && args.is_empty() {
                    ctx.subscriptions
                        .keys()
                        .filter(|(p, _)| *p == pattern)
                        .map(|(_, n)| n.clone())
                        .collect::<Vec<_>>()
                } else {
                    match args
                        .iter()
                        .map(|a| String::from_utf8(a.clone()))
                        .collect::<Result<Vec<_>, _>>()
                    {
                        Ok(names) => names,
                        Err(_) => return Reply::error("channel names must be UTF-8"),
                    }
                };
                let mut replies = vec![];
                if names.is_empty() {
                    replies.push(Reply::Push(vec![
                        Reply::bulk(name.to_lowercase()),
                        Reply::Bulk(None),
                        Reply::Integer(ctx.subscriptions.len() as i64),
                    ]));
                }
                for channel in names {
                    let key = (pattern, channel.clone());
                    if removing {
                        if let Some(handle) = ctx.subscriptions.remove(&key) {
                            handle.abort();
                            let _ = handle.await;
                        }
                    } else if !ctx.subscriptions.contains_key(&key) {
                        use ssdb_core::pubsub::{Closed, Pattern};
                        let mut subscription = self.core.listen(
                            &prefix,
                            vec![if pattern {
                                Pattern::Glob(channel.clone())
                            } else {
                                Pattern::Exact(channel.clone())
                            }],
                        );
                        let tx = ctx.events.clone();
                        let closing = ctx.closing.clone();
                        let name = channel.clone();
                        ctx.subscriptions.insert(
                            key,
                            tokio::spawn(async move {
                                while let Some(ssdb_core::pubsub::Message {
                                    channel,
                                    payload: message,
                                    ..
                                }) = subscription.recv().await
                                {
                                    let mut values = vec![Reply::bulk(if pattern {
                                        "pmessage"
                                    } else {
                                        "message"
                                    })];
                                    if pattern {
                                        values.push(Reply::bulk(name.clone()));
                                    }
                                    values.push(Reply::bulk(channel));
                                    values.push(Reply::bulk(message));
                                    if tx.send(Reply::Push(values)).await.is_err() {
                                        break;
                                    }
                                }
                                if subscription.closed() == Some(Closed::SlowConsumer) {
                                    let _ = closing.send(true);
                                }
                            }),
                        );
                    }
                    replies.push(Reply::Push(vec![
                        Reply::bulk(name.to_lowercase()),
                        Reply::bulk(channel),
                        Reply::Integer(ctx.subscriptions.len() as i64),
                    ]));
                }
                Reply::Many(replies)
            }
            "PUBLISH" if args.len() == 2 => {
                let Ok(channel) = std::str::from_utf8(&args[0]) else {
                    return Reply::error("channel names must be UTF-8");
                };
                Reply::Integer(self.core.publish_message(
                    &(ctx.channel_prefix() + channel),
                    args[1].clone(),
                    None,
                ) as i64)
            }
            "PUBSUB" if !args.is_empty() => {
                let prefix = ctx.channel_prefix();
                match text(0).to_uppercase().as_str() {
                    "CHANNELS" => Reply::Array(
                        self.core
                            .pubsub_channels(
                                &(prefix.clone() + if args.len() > 1 { text(1) } else { "*" }),
                            )
                            .iter()
                            .filter_map(|s| s.strip_prefix(&prefix))
                            .map(Reply::bulk)
                            .collect(),
                    ),
                    "NUMSUB" => Reply::Array(
                        args[1..]
                            .iter()
                            .flat_map(|s| {
                                [
                                    Reply::bulk(s.clone()),
                                    Reply::Integer(self.core.pubsub_numsub(
                                        &(prefix.clone() + &String::from_utf8_lossy(s)),
                                    ) as i64),
                                ]
                            })
                            .collect(),
                    ),
                    _ => Reply::error("unsupported PUBSUB command"),
                }
            }
            "MULTI" if args.is_empty() => {
                if ctx.queued.is_some() {
                    Reply::error("MULTI calls can not be nested")
                } else {
                    ctx.queued = Some(vec![]);
                    ctx.queue_failed = false;
                    Reply::ok()
                }
            }
            "DISCARD" if args.is_empty() => {
                if ctx.queued.take().is_none() {
                    Reply::error("DISCARD without MULTI")
                } else {
                    ctx.queue_failed = false;
                    ctx.watched.clear();
                    Reply::ok()
                }
            }
            "WATCH" if !args.is_empty() => {
                let _guard = self.gate.alone().await;
                for key in args {
                    let Ok(key) = std::str::from_utf8(key) else {
                        return Reply::error("binary (non UTF-8) keys are not supported");
                    };
                    if ctx.identity.is_some() {
                        if let Err(e) = ctx.rules.check_key(key) {
                            return Reply::error(e.message());
                        }
                    }
                    let key = ctx.identity.as_ref().map_or(key.to_owned(), |(id, _)| {
                        crate::scope::Scope::new(id).key(key)
                    });
                    match self.core.fingerprint(&key).await {
                        Ok(snapshot) => {
                            ctx.watched.insert(key, snapshot);
                        }
                        Err(e) => return Reply::error(e.message()),
                    }
                }
                Reply::ok()
            }
            "UNWATCH" if args.is_empty() => {
                ctx.watched.clear();
                Reply::ok()
            }
            "EXEC" if args.is_empty() => {
                let Some(queue) = ctx.queued.take() else {
                    return Reply::error("EXEC without MULTI");
                };
                let watched = std::mem::take(&mut ctx.watched);
                if std::mem::take(&mut ctx.queue_failed) {
                    return Reply::error(
                        "EXECABORT Transaction discarded because of previous errors.",
                    );
                }
                let _guard = self.gate.alone().await;
                // Step 12.8: the queue runs with its writes staged and is committed as
                // one batch, so a crash leaves all of it or none. WATCH is checked
                // before and again before the commit: a write through the native API
                // (which the RESP gate does not hold back) drops the whole transaction.
                if let Some(reply) = self.watch_broken(&watched).await {
                    return reply;
                }
                let (replies, staged) = self
                    .core
                    .run_staged(async {
                        let mut replies = vec![];
                        for command in queue {
                            let word = String::from_utf8_lossy(&command[0]).to_uppercase();
                            let reply =
                                match Box::pin(self.command_with_events(ctx, &word, &command[1..]))
                                    .await
                                {
                                    Ok(reply) => reply,
                                    Err(e) => Reply::error(e.message()),
                                };
                            replies.push(reply);
                        }
                        replies
                    })
                    .await;
                if let Some(reply) = self.watch_broken(&watched).await {
                    return reply;
                }
                if let Err(e) = self.core.commit_staged(staged).await {
                    return Reply::error(e.message());
                }
                Reply::Array(replies)
            }
            "AUTH" => {
                if !(1..=2).contains(&args.len()) {
                    return wrong();
                }
                let user = if args.len() == 2 { text(0) } else { "default" };
                if self.password.is_none() && user == "default" {
                    return Reply::error(
                        "AUTH called without any password configured for the default user",
                    );
                }
                if self.sign_in(ctx, user, text(args.len() - 1)) {
                    Reply::ok()
                } else {
                    bad_password()
                }
            }
            "HELLO" => {
                if !args.is_empty() && !matches!(text(0), "2" | "3") {
                    return Reply::error("NOPROTO unsupported protocol version");
                }
                let mut at = 1;
                while at < args.len() {
                    match text(at).to_uppercase().as_str() {
                        "AUTH" if at + 2 < args.len() => {
                            if !(self.password.is_none() && text(at + 1) == "default"
                                || self.sign_in(ctx, text(at + 1), text(at + 2)))
                            {
                                return bad_password();
                            }
                            at += 3;
                        }
                        "SETNAME" if at + 1 < args.len() => {
                            ctx.name = Some(text(at + 1).into());
                            at += 2;
                        }
                        _ => return Reply::error("syntax error"),
                    }
                }
                if !ctx.authenticated {
                    return Reply::error(
                        "NOAUTH HELLO must be called with the client already authenticated",
                    );
                }
                if !args.is_empty() {
                    ctx.protocol = if text(0) == "3" { 3 } else { 2 };
                }
                Reply::Map(
                    vec![
                        ("server", Reply::bulk("ssdiskdb")),
                        ("version", Reply::bulk("7.0.0")),
                        ("proto", Reply::Integer(ctx.protocol as i64)),
                        ("id", Reply::Integer(ctx.id as i64)),
                        ("mode", Reply::bulk("standalone")),
                        ("role", Reply::bulk("master")),
                        ("modules", Reply::Array(vec![])),
                    ]
                    .into_iter()
                    .map(|(k, v)| (Reply::bulk(k), v))
                    .collect(),
                )
            }
            "PING" if args.len() <= 1 => {
                if args.is_empty() {
                    Reply::Simple("PONG".into())
                } else {
                    Reply::bulk(args[0].clone())
                }
            }
            "ECHO" if args.len() == 1 => Reply::bulk(args[0].clone()),
            "QUIT" if args.is_empty() => Reply::ok(),
            "RESET" if args.is_empty() => {
                ctx.protocol = 2;
                ctx.authenticated = self.password.is_none();
                ctx.identity = None;
                ctx.name = None;
                ctx.queued = None;
                ctx.queue_failed = false;
                ctx.watched.clear();
                ctx.clear_subscriptions();
                Reply::Simple("RESET".into())
            }
            "SELECT" if args.len() == 1 => {
                if text(0) == "0" {
                    Reply::ok()
                } else {
                    Reply::error("DB index is out of range")
                }
            }
            "CLIENT" if !args.is_empty() => match text(0).to_uppercase().as_str() {
                "SETNAME" if args.len() == 2 => {
                    ctx.name = Some(text(1).into());
                    Reply::ok()
                }
                "GETNAME" => Reply::Bulk(ctx.name.clone().map(String::into_bytes)),
                "ID" => Reply::Integer(ctx.id as i64),
                "SETINFO" if args.len() == 3 => {
                    match text(1).to_uppercase().as_str() {
                        "LIB-NAME" => ctx.lib_name = text(2).into(),
                        "LIB-VER" => ctx.lib_version = text(2).into(),
                        _ => return Reply::error("Unrecognized option"),
                    };
                    Reply::ok()
                }
                "INFO" | "LIST" => Reply::bulk(format!(
                    "id={} name={} db=0 lib-name={} lib-ver={}\n",
                    ctx.id,
                    ctx.name.as_deref().unwrap_or(""),
                    ctx.lib_name,
                    ctx.lib_version
                )),
                "NO-EVICT" | "NO-TOUCH" => Reply::ok(),
                sub => Reply::error(format!("CLIENT {sub} is not supported")),
            },
            "INFO" => {
                let mut report = format!(
                    "# Server\r\nredis_version:7.0.0\r\nredis_mode:standalone\r\nssdiskdb:1\r\nprocess_id:{}\r\n\r\n# Persistence\r\nloading:0\r\n",
                    std::process::id()
                );
                if matches!(
                    text(0).to_lowercase().as_str(),
                    "keyspace" | "all" | "everything"
                ) {
                    match self.data(ctx, "dbsize", vec![]).await {
                        Ok(Value::Number(n)) => report.push_str(&format!(
                            "\r\n# Keyspace\r\ndb0:keys={n},expires=0,avg_ttl=0\r\n"
                        )),
                        _ => return Reply::error("Could not read keyspace"),
                    }
                }
                Reply::bulk(report)
            }
            "PING" | "ECHO" | "QUIT" | "RESET" | "SELECT" | "CLIENT" => wrong(),
            _ if matches!(
                name.as_str(),
                "BLPOP" | "BRPOP" | "BLMOVE" | "BRPOPLPUSH" | "BZPOPMIN" | "BZPOPMAX"
            ) || matches!(name.as_str(), "XREAD" | "XREADGROUP")
                && args.iter().any(|a| a.eq_ignore_ascii_case(b"BLOCK")) =>
            {
                match Box::pin(self.blocking_command(ctx, &name, args)).await {
                    Ok(reply) => reply,
                    Err(e) => Reply::error(e.message()),
                }
            }
            _ => {
                let _pass = self.pass(ctx, &name, args).await;
                match Box::pin(self.command_with_events(ctx, &name, args)).await {
                    Ok(reply) => reply,
                    Err(e) => Reply::error(e.message()),
                }
            }
        }
    }
    async fn connection(
        &self,
        mut stream: impl AsyncRead + AsyncWrite + Unpin,
        ip: SocketAddr,
        mut stop: watch::Receiver<bool>,
    ) -> io::Result<()> {
        let (events, mut incoming) = tokio::sync::mpsc::channel(128);
        let (closing, mut closed) = watch::channel(false);
        let mut ctx = Context {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            protocol: 2,
            authenticated: self.password.is_none(),
            name: None,
            lib_name: String::new(),
            lib_version: String::new(),
            identity: None,
            rules: crate::access::Rules::full(),
            throttled: None,
            ip,
            queued: None,
            queue_failed: false,
            watched: Default::default(),
            subscriptions: Default::default(),
            events,
            closing: Arc::new(closing),
        };
        let mut input = Vec::new();
        let mut chunk = [0; 8192];
        while !*stop.borrow() {
            match parse(&input) {
                Ok(Some((command, used))) => {
                    let quit = command
                        .first()
                        .is_some_and(|v| v.eq_ignore_ascii_case(b"QUIT"));
                    let mut output = Vec::new();
                    // A blocked consumer must stop when its socket closes. Read ahead only
                    // into the bounded input buffer; keep command execution in order.
                    let blocking = command.first().is_some_and(|b| {
                        matches!(
                            String::from_utf8_lossy(b).to_uppercase().as_str(),
                            "BLPOP"
                                | "BRPOP"
                                | "BLMOVE"
                                | "BRPOPLPUSH"
                                | "BZPOPMIN"
                                | "BZPOPMAX"
                                | "XREAD"
                                | "XREADGROUP"
                        )
                    });
                    let reply = if blocking {
                        let task = Box::pin(self.execute(&mut ctx, &command));
                        tokio::pin!(task);
                        loop {
                            tokio::select! {
                                biased;
                                _=stop.changed()=>return Ok(()),
                                r=stream.read(&mut chunk)=>{
                                    let n=r?;if n==0||input.len()+n>MAX_REQUEST{return Ok(());}
                                    input.extend_from_slice(&chunk[..n]);
                                },
                                reply=&mut task=>break reply
                            }
                        }
                    } else {
                        Box::pin(self.execute(&mut ctx, &command)).await
                    };
                    reply.encode(ctx.protocol, &mut output);
                    tokio::select! { _=stop.changed()=>break,r=stream.write_all(&output)=>r? }
                    input.drain(..used);
                    if quit {
                        break;
                    }
                }
                Ok(None) => {
                    if input.len() >= MAX_REQUEST {
                        break;
                    }
                    let n = tokio::select! {
                        _=stop.changed()=>break,
                        _=closed.changed()=>break,
                        event=incoming.recv()=>{
                            if let Some(event)=event{
                                let mut output=Vec::new();
                                event.encode(ctx.protocol,&mut output);
                                tokio::select!{_=closed.changed()=>break,_=stop.changed()=>break,r=stream.write_all(&output)=>r?}
                            }
                            continue;
                        },
                        r=stream.read(&mut chunk)=>r?
                    };
                    if n == 0 {
                        break;
                    }
                    input.extend_from_slice(&chunk[..n]);
                }
                Err(e) => {
                    let mut output = Vec::new();
                    Reply::error(e).encode(ctx.protocol, &mut output);
                    stream.write_all(&output).await?;
                    break;
                }
            }
        }
        Ok(())
    }
}
async fn tls_config(config: &Config) -> io::Result<Option<tokio_rustls::TlsAcceptor>> {
    let (Some(cert), Some(key)) = (&config.resp_cert, &config.resp_key) else {
        return Ok(None);
    };
    let cert = tokio::fs::read(cert).await?;
    let key = tokio::fs::read(key).await?;
    let chain = rustls_pemfile::certs(&mut cert.as_slice()).collect::<io::Result<Vec<_>>>()?;
    let key = rustls_pemfile::private_key(&mut key.as_slice())?
        .ok_or_else(|| io::Error::other("Missing RESP private key"))?;
    let provider = rustls::crypto::CryptoProvider::get_default()
        .cloned()
        .unwrap_or_else(|| Arc::new(crate::ring_provider()));
    let builder = rustls::ServerConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)?;
    let builder = if let Some(ca) = &config.resp_ca {
        let ca = tokio::fs::read(ca).await?;
        let mut roots = rustls::RootCertStore::empty();
        for cert in rustls_pemfile::certs(&mut ca.as_slice()) {
            roots.add(cert?).map_err(io::Error::other)?;
        }
        builder.with_client_cert_verifier(
            rustls::server::WebPkiClientVerifier::builder_with_provider(Arc::new(roots), provider)
                .build()
                .map_err(io::Error::other)?,
        )
    } else {
        builder.with_no_client_auth()
    };
    Ok(Some(tokio_rustls::TlsAcceptor::from(Arc::new(
        builder
            .with_single_cert(chain, key)
            .map_err(io::Error::other)?,
    ))))
}
pub(crate) async fn serve(
    listener: Option<TcpListener>,
    core: Arc<Core<LevelStorage>>,
    auth: Arc<AuthStore>,
    config: Config,
    mut stop: watch::Receiver<bool>,
) -> io::Result<()> {
    let Some(listener) = listener else {
        return Ok(());
    };
    let tls = tls_config(&config).await?;
    let server = Server {
        core,
        auth,
        password: config
            .resp_password
            .filter(|s| !s.is_empty())
            .map(Arc::from),
        gate: Default::default(),
        cursors: Default::default(),
    };
    let mut connections = tokio::task::JoinSet::new();
    while !*stop.borrow() {
        tokio::select! {
            _=stop.changed()=>break,
            accepted=listener.accept()=>{let(stream,ip)=accepted?;let _=stream.set_nodelay(true);let server=server.clone();let mut rx=stop.clone();let tls=tls.clone();connections.spawn(async move{
                if let Some(tls)=tls{
                    let result=tokio::select!{_=rx.changed()=>return,result=tls.accept(stream)=>result};
                    if let Ok(stream)=result{let _=server.connection(stream,ip,rx).await;}
                }else{let _=server.connection(stream,ip,rx).await;}
            });},
            _=connections.join_next(),if !connections.is_empty()=>{},
        }
    }
    while connections.join_next().await.is_some() {}
    Ok(())
}

#[cfg(test)]
mod pubsub_tests {
    use super::*;
    use tokio::net::TcpStream;
    use tokio::time::{Duration, timeout};

    async fn start() -> (SocketAddr, watch::Sender<bool>, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(
            Core::<LevelStorage>::open_level(dir.path(), Default::default(), Default::default())
                .await
                .unwrap(),
        );
        let auth = Arc::new(AuthStore::open(dir.path()).unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, rx) = watch::channel(false);
        tokio::spawn(serve(Some(listener), core, auth, Config::default(), rx));
        (address, stop, dir)
    }
    fn command(parts: &[&[u8]]) -> Vec<u8> {
        let mut out = format!("*{}\r\n", parts.len()).into_bytes();
        for p in parts {
            out.extend(format!("${}\r\n", p.len()).as_bytes());
            out.extend(*p);
            out.extend(b"\r\n");
        }
        out
    }
    async fn expect(stream: &mut TcpStream, needle: &[u8]) {
        let mut seen = vec![];
        let mut chunk = [0; 4096];
        timeout(Duration::from_secs(5), async {
            while !seen.windows(needle.len()).any(|w| w == needle) {
                let n = stream.read(&mut chunk).await.unwrap();
                assert!(n > 0, "closed before {:?}", String::from_utf8_lossy(needle));
                seen.extend(&chunk[..n]);
            }
        })
        .await
        .unwrap_or_else(|_| {
            panic!(
                "no {:?} in {:?}",
                String::from_utf8_lossy(needle),
                String::from_utf8_lossy(&seen)
            )
        });
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn binary_messages_and_patterns() {
        let (address, _stop, _dir) = start().await;
        let mut sub = TcpStream::connect(address).await.unwrap();
        let mut publisher = TcpStream::connect(address).await.unwrap();
        sub.write_all(&command(&[b"SUBSCRIBE", b"bin"]))
            .await
            .unwrap();
        expect(&mut sub, b"$9\r\nsubscribe\r\n$3\r\nbin\r\n:1\r\n").await;
        sub.write_all(&command(&[b"PSUBSCRIBE", b"orders.*"]))
            .await
            .unwrap();
        expect(&mut sub, b"$10\r\npsubscribe\r\n$8\r\norders.*\r\n:2\r\n").await;
        let payload: &[u8] = b"\x00\xff\r\nraw";
        publisher
            .write_all(&command(&[b"PUBLISH", b"bin", payload]))
            .await
            .unwrap();
        expect(&mut publisher, b":1\r\n").await;
        let mut want = b"$7\r\nmessage\r\n$3\r\nbin\r\n$7\r\n".to_vec();
        want.extend(payload);
        expect(&mut sub, &want).await;
        publisher
            .write_all(&command(&[b"PUBLISH", b"orders.new", b"x"]))
            .await
            .unwrap();
        expect(&mut publisher, b":1\r\n").await;
        expect(
            &mut sub,
            b"$8\r\npmessage\r\n$8\r\norders.*\r\n$10\r\norders.new\r\n$1\r\nx\r\n",
        )
        .await;
        publisher
            .write_all(&command(&[b"PUBLISH", b"\xff", b"x"]))
            .await
            .unwrap();
        expect(&mut publisher, b"-ERR channel names must be UTF-8").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn keyspace_events_use_redis_names() {
        let (address, _stop, _dir) = start().await;
        let mut sub = TcpStream::connect(address).await.unwrap();
        let mut c = TcpStream::connect(address).await.unwrap();
        c.write_all(&command(&[
            b"CONFIG",
            b"SET",
            b"notify-keyspace-events",
            b"KQ",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"-ERR Invalid argument").await;
        c.write_all(&command(&[
            b"CONFIG",
            b"SET",
            b"notify-keyspace-events",
            b"KEA",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"+OK\r\n").await;
        c.write_all(&command(&[b"CONFIG", b"GET", b"notify-*"]))
            .await
            .unwrap();
        expect(&mut c, b"$22\r\nnotify-keyspace-events\r\n$3\r\nAKE\r\n").await;
        sub.write_all(&command(&[b"PSUBSCRIBE", b"__keyevent@0__:*"]))
            .await
            .unwrap();
        expect(&mut sub, b":1\r\n").await;
        let event = |name: &str, key: &str| {
            format!(
                "$8\r\npmessage\r\n$16\r\n__keyevent@0__:*\r\n${}\r\n__keyevent@0__:{name}\r\n${}\r\n{key}\r\n",
                15 + name.len(),
                key.len()
            )
            .into_bytes()
        };
        for (cmd, reply, name, key) in [
            (vec![&b"SET"[..], b"k", b"v"], &b"+OK"[..], "set", "k"),
            (vec![&b"RPUSH"[..], b"src", b"a"], b":1", "rpush", "src"),
            (
                vec![&b"LMOVE"[..], b"src", b"dst", b"LEFT", b"RIGHT"],
                b"$1",
                "lpop",
                "src",
            ),
            (vec![&b"SADD"[..], b"s", b"m"], b":1", "sadd", "s"),
            (vec![&b"SADD"[..], b"s", b"m"], b":0", "", ""),
            (vec![&b"DEL"[..], b"k", b"missing"], b":1", "del", "k"),
        ] {
            c.write_all(&command(&cmd)).await.unwrap();
            expect(&mut c, reply).await;
            if !name.is_empty() {
                expect(&mut sub, &event(name, key)).await;
            }
        }
        // LMOVE also pushed to dst; SADD of an existing member published nothing.
        c.write_all(&command(&[b"EXPIRE", b"dst", b"100"]))
            .await
            .unwrap();
        expect(&mut c, b":1").await;
        expect(&mut sub, &event("expire", "dst")).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn exec_runs_staged_and_watch_aborts() {
        let (address, _stop, _dir) = start().await;
        let mut a = TcpStream::connect(address).await.unwrap();
        let mut b = TcpStream::connect(address).await.unwrap();
        for cmd in [
            &[&b"MULTI"[..]][..],
            &[b"SET", b"n", b"1"],
            &[b"INCR", b"n"],
            &[b"GET", b"n"],
        ] {
            a.write_all(&command(cmd)).await.unwrap();
        }
        a.write_all(&command(&[b"EXEC"])).await.unwrap();
        expect(&mut a, b"*3\r\n+OK\r\n:2\r\n$1\r\n2\r\n").await;
        // A failing command does not undo the others (as in Redis).
        for cmd in [
            &[&b"MULTI"[..]][..],
            &[b"SET", b"k", b"v"],
            &[b"INCR", b"k"],
            &[b"SET", b"k2", b"w"],
        ] {
            a.write_all(&command(cmd)).await.unwrap();
        }
        a.write_all(&command(&[b"EXEC"])).await.unwrap();
        expect(&mut a, b"*3\r\n+OK\r\n-ERR").await;
        a.write_all(&command(&[b"GET", b"k2"])).await.unwrap();
        expect(&mut a, b"$1\r\nw\r\n").await;
        // WATCH: another client changes the key, EXEC returns null and writes nothing.
        a.write_all(&command(&[b"WATCH", b"w"])).await.unwrap();
        expect(&mut a, b"+OK\r\n").await;
        b.write_all(&command(&[b"SET", b"w", b"theirs"]))
            .await
            .unwrap();
        expect(&mut b, b"+OK\r\n").await;
        for cmd in [
            &[&b"MULTI"[..]][..],
            &[b"SET", b"w", b"mine"],
            &[b"SET", b"other", b"x"],
        ] {
            a.write_all(&command(cmd)).await.unwrap();
        }
        a.write_all(&command(&[b"EXEC"])).await.unwrap();
        expect(&mut a, b"*-1\r\n").await;
        a.write_all(&command(&[b"MGET", b"w", b"other"]))
            .await
            .unwrap();
        expect(&mut a, b"*2\r\n$6\r\ntheirs\r\n$-1\r\n").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn slow_subscriber_is_disconnected() {
        let (address, _stop, _dir) = start().await;
        let mut sub = TcpStream::connect(address).await.unwrap();
        let mut publisher = TcpStream::connect(address).await.unwrap();
        sub.write_all(&command(&[b"SUBSCRIBE", b"slow"]))
            .await
            .unwrap();
        expect(&mut sub, b":1\r\n").await;
        // The subscriber stops reading; the publisher keeps sending 256 KiB messages.
        let big = vec![b'x'; 256 << 10];
        let mut cut = false;
        for _ in 0..4000 {
            publisher
                .write_all(&command(&[b"PUBLISH", b"slow", &big]))
                .await
                .unwrap();
            let mut reply = [0; 4];
            timeout(Duration::from_secs(5), publisher.read_exact(&mut reply))
                .await
                .unwrap()
                .unwrap();
            if &reply == b":0\r\n" {
                cut = true;
                break;
            }
            assert_eq!(&reply, b":1\r\n");
        }
        assert!(cut, "subscriber was never cut off");
        // Its connection ends: reading drains what was sent, then EOF.
        let mut chunk = vec![0; 1 << 20];
        timeout(Duration::from_secs(30), async {
            while sub.read(&mut chunk).await.map(|n| n > 0).unwrap_or(false) {}
        })
        .await
        .expect("connection was not closed");
        // The server still serves others.
        publisher.write_all(&command(&[b"PING"])).await.unwrap();
        expect(&mut publisher, b"+PONG\r\n").await;
    }

    async fn start_core() -> (
        SocketAddr,
        Arc<Core<LevelStorage>>,
        watch::Sender<bool>,
        tempfile::TempDir,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(
            Core::<LevelStorage>::open_level(dir.path(), Default::default(), Default::default())
                .await
                .unwrap(),
        );
        let auth = Arc::new(AuthStore::open(dir.path()).unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (stop, rx) = watch::channel(false);
        tokio::spawn(serve(
            Some(listener),
            core.clone(),
            auth,
            Config::default(),
            rx,
        ));
        (address, core, stop, dir)
    }
    async fn blocked(core: &Core<LevelStorage>, n: usize) {
        timeout(Duration::from_secs(5), async {
            while core.blocked_clients() != n {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("blocked clients != {n}"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn blocking_pops_wake_on_push_and_serve_one_client_each() {
        let (address, core, _stop, _dir) = start_core().await;
        let mut a = TcpStream::connect(address).await.unwrap();
        let mut b = TcpStream::connect(address).await.unwrap();
        let mut writer = TcpStream::connect(address).await.unwrap();
        a.write_all(&command(&[b"BLPOP", b"jobs", b"0"]))
            .await
            .unwrap();
        blocked(&core, 1).await;
        b.write_all(&command(&[b"BLPOP", b"jobs", b"0"]))
            .await
            .unwrap();
        blocked(&core, 2).await;
        let started = std::time::Instant::now();
        writer
            .write_all(&command(&[b"RPUSH", b"jobs", b"one"]))
            .await
            .unwrap();
        expect(&mut writer, b":1\r\n").await;
        // Exactly one client gets "one"; the other keeps waiting.
        let (mut first_a, mut first_b) = ([0u8; 64], [0u8; 64]);
        let (got, first) = tokio::select! {
            n = a.read(&mut first_a) => { n.unwrap(); ('a', first_a) }
            n = b.read(&mut first_b) => { n.unwrap(); ('b', first_b) }
        };
        assert!(String::from_utf8_lossy(&first).contains("$4\r\njobs\r\n$3\r\none\r\n"));
        assert!(
            started.elapsed() < Duration::from_millis(500),
            "{:?}",
            started.elapsed()
        );
        blocked(&core, 1).await;
        writer
            .write_all(&command(&[b"RPUSH", b"jobs", b"two"]))
            .await
            .unwrap();
        expect(&mut writer, b":1\r\n").await;
        let other = if got == 'a' { &mut b } else { &mut a };
        expect(other, b"$3\r\ntwo\r\n").await;
        blocked(&core, 0).await;
        // A closed connection cancels its wait.
        let mut c = TcpStream::connect(address).await.unwrap();
        c.write_all(&command(&[b"BRPOP", b"never", b"0"]))
            .await
            .unwrap();
        blocked(&core, 1).await;
        drop(c);
        blocked(&core, 0).await;
        // Timeouts return a null array.
        writer
            .write_all(&command(&[b"BLPOP", b"never", b"0.05"]))
            .await
            .unwrap();
        expect(&mut writer, b"*-1\r\n").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn blmove_bzpop_and_atomic_lmove_zpop() {
        let (address, core, _stop, _dir) = start_core().await;
        let mut waiter = TcpStream::connect(address).await.unwrap();
        let mut writer = TcpStream::connect(address).await.unwrap();
        waiter
            .write_all(&command(&[
                b"BLMOVE", b"src", b"dst", b"LEFT", b"RIGHT", b"5",
            ]))
            .await
            .unwrap();
        blocked(&core, 1).await;
        writer
            .write_all(&command(&[b"RPUSH", b"src", b"x", b"y"]))
            .await
            .unwrap();
        expect(&mut writer, b":2\r\n").await;
        expect(&mut waiter, b"$1\r\nx\r\n").await;
        writer
            .write_all(&command(&[b"LRANGE", b"dst", b"0", b"-1"]))
            .await
            .unwrap();
        expect(&mut writer, b"*1\r\n$1\r\nx\r\n").await;
        waiter
            .write_all(&command(&[b"BZPOPMIN", b"board", b"5"]))
            .await
            .unwrap();
        blocked(&core, 1).await;
        writer
            .write_all(&command(&[b"ZADD", b"board", b"2", b"bob", b"1", b"amy"]))
            .await
            .unwrap();
        expect(&mut writer, b":2\r\n").await;
        // Woken by the first member written; pops the lowest live one.
        expect(&mut waiter, b"$5\r\nboard\r\n$3\r\n").await;
        writer
            .write_all(&command(&[b"ZPOPMAX", b"board"]))
            .await
            .unwrap();
        expect(&mut writer, b"*2\r\n$3\r\n").await;
        writer
            .write_all(&command(&[b"ZCARD", b"board"]))
            .await
            .unwrap();
        expect(&mut writer, b":0\r\n").await;
        writer
            .write_all(&command(&[b"LMOVE", b"src", b"dst", b"UP", b"LEFT"]))
            .await
            .unwrap();
        expect(&mut writer, b"-ERR syntax error").await;
        writer
            .write_all(&command(&[b"LMOVE", b"src", b"dst", b"RIGHT", b"LEFT"]))
            .await
            .unwrap();
        expect(&mut writer, b"$1\r\ny\r\n").await;
        writer
            .write_all(&command(&[b"LMOVE", b"src", b"dst", b"RIGHT", b"LEFT"]))
            .await
            .unwrap();
        expect(&mut writer, b"$-1\r\n").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn xread_block_wakes_on_xadd() {
        let (address, core, _stop, _dir) = start_core().await;
        let mut reader = TcpStream::connect(address).await.unwrap();
        let mut writer = TcpStream::connect(address).await.unwrap();
        reader
            .write_all(&command(&[
                b"XREAD", b"BLOCK", b"5000", b"STREAMS", b"events", b"$",
            ]))
            .await
            .unwrap();
        blocked(&core, 1).await;
        let started = std::time::Instant::now();
        writer
            .write_all(&command(&[b"XADD", b"events", b"*", b"kind", b"login"]))
            .await
            .unwrap();
        expect(&mut reader, b"$4\r\nkind\r\n$5\r\nlogin\r\n").await;
        assert!(started.elapsed() < Duration::from_millis(500));
        reader
            .write_all(&command(&[
                b"XREAD", b"BLOCK", b"50", b"STREAMS", b"events", b"$",
            ]))
            .await
            .unwrap();
        expect(&mut reader, b"*-1\r\n").await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn consumer_groups_over_resp() {
        let (address, core, _stop, _dir) = start_core().await;
        let mut c = TcpStream::connect(address).await.unwrap();
        let mut worker = TcpStream::connect(address).await.unwrap();
        c.write_all(&command(&[
            b"XGROUP",
            b"CREATE",
            b"jobs",
            b"g",
            b"$",
            b"MKSTREAM",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"+OK\r\n").await;
        c.write_all(&command(&[b"XGROUP", b"CREATE", b"jobs", b"g", b"$"]))
            .await
            .unwrap();
        expect(&mut c, b"-BUSYGROUP Consumer Group name already exists\r\n").await;
        c.write_all(&command(&[
            b"XREADGROUP",
            b"GROUP",
            b"nope",
            b"w",
            b"STREAMS",
            b"jobs",
            b">",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"-NOGROUP No such key").await;
        // A blocked XREADGROUP is woken by XADD.
        worker
            .write_all(&command(&[
                b"XREADGROUP",
                b"GROUP",
                b"g",
                b"w1",
                b"COUNT",
                b"10",
                b"BLOCK",
                b"5000",
                b"STREAMS",
                b"jobs",
                b">",
            ]))
            .await
            .unwrap();
        blocked(&core, 1).await;
        c.write_all(&command(&[b"XADD", b"jobs", b"1-0", b"task", b"a"]))
            .await
            .unwrap();
        expect(&mut c, b"$3\r\n1-0\r\n").await;
        expect(
            &mut worker,
            b"$4\r\njobs\r\n*1\r\n*2\r\n$3\r\n1-0\r\n*2\r\n$4\r\ntask\r\n$1\r\na\r\n",
        )
        .await;
        c.write_all(&command(&[b"XADD", b"jobs", b"2-0", b"task", b"b"]))
            .await
            .unwrap();
        expect(&mut c, b"$3\r\n2-0\r\n").await;
        worker
            .write_all(&command(&[
                b"XREADGROUP",
                b"GROUP",
                b"g",
                b"w1",
                b"STREAMS",
                b"jobs",
                b">",
            ]))
            .await
            .unwrap();
        expect(&mut worker, b"$3\r\n2-0\r\n").await;
        worker
            .write_all(&command(&[
                b"XREADGROUP",
                b"GROUP",
                b"g",
                b"w1",
                b"STREAMS",
                b"jobs",
                b">",
            ]))
            .await
            .unwrap();
        expect(&mut worker, b"*-1\r\n").await;
        c.write_all(&command(&[b"XPENDING", b"jobs", b"g"]))
            .await
            .unwrap();
        expect(
            &mut c,
            b"*4\r\n:2\r\n$3\r\n1-0\r\n$3\r\n2-0\r\n*1\r\n*2\r\n$2\r\nw1\r\n$1\r\n2\r\n",
        )
        .await;
        c.write_all(&command(&[b"XACK", b"jobs", b"g", b"1-0"]))
            .await
            .unwrap();
        expect(&mut c, b":1\r\n").await;
        c.write_all(&command(&[b"XPENDING", b"jobs", b"g", b"-", b"+", b"10"]))
            .await
            .unwrap();
        expect(&mut c, b"*1\r\n*4\r\n$3\r\n2-0\r\n$2\r\nw1\r\n:").await;
        // w1 died: another worker takes its entry.
        c.write_all(&command(&[
            b"XAUTOCLAIM",
            b"jobs",
            b"g",
            b"w2",
            b"0",
            b"0-0",
            b"COUNT",
            b"10",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"*3\r\n$3\r\n0-0\r\n*1\r\n*2\r\n$3\r\n2-0\r\n").await;
        c.write_all(&command(&[
            b"XCLAIM", b"jobs", b"g", b"w3", b"0", b"2-0", b"JUSTID",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"*1\r\n$3\r\n2-0\r\n").await;
        c.write_all(&command(&[b"XINFO", b"GROUPS", b"jobs"]))
            .await
            .unwrap();
        expect(
            &mut c,
            b"$4\r\nname\r\n$1\r\ng\r\n$9\r\nconsumers\r\n:3\r\n$7\r\npending\r\n:1\r\n",
        )
        .await;
        // Retention by age: everything older than 1 s goes (IDs 1-0, 2-0 are from 1970).
        c.write_all(&command(&[b"XTRIM", b"jobs", b"MAXAGE", b"1000"]))
            .await
            .unwrap();
        expect(&mut c, b":2\r\n").await;
        // Pending entry whose stream entry is gone: history read gives nil fields.
        c.write_all(&command(&[
            b"XREADGROUP",
            b"GROUP",
            b"g",
            b"w3",
            b"STREAMS",
            b"jobs",
            b"0",
        ]))
        .await
        .unwrap();
        expect(&mut c, b"*1\r\n*2\r\n$3\r\n2-0\r\n*-1\r\n").await;
        c.write_all(&command(&[b"DEL", b"jobs"])).await.unwrap();
        expect(&mut c, b":").await;
        c.write_all(&command(&[b"XINFO", b"GROUPS", b"jobs"]))
            .await
            .unwrap();
        expect(&mut c, b"-ERR no such key").await;
    }
}
