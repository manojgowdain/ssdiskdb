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
}
impl Reply {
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
                let code = if [
                    "ERR ",
                    "NOAUTH ",
                    "WRONGPASS ",
                    "NOPROTO ",
                    "WRONGTYPE ",
                    "READONLY ",
                    "EXECABORT ",
                ]
                .iter()
                .any(|p| s.starts_with(p))
                {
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
struct Context {
    id: u64,
    protocol: u8,
    authenticated: bool,
    name: Option<String>,
    lib_name: String,
    lib_version: String,
    identity: Option<(String, String)>,
    ip: SocketAddr,
}
#[derive(Clone)]
struct Server {
    core: Arc<Core<LevelStorage>>,
    auth: Arc<AuthStore>,
    password: Option<Arc<str>>,
    gate: Arc<tokio::sync::Mutex<()>>,
}
impl Server {
    fn sign_in(&self, ctx: &mut Context, user: &str, secret: &str) -> bool {
        if user != "default" {
            if let Ok(Some(id)) =
                self.auth
                    .authenticate(&ctx.ip.ip().to_string(), Some(user), secret)
            {
                ctx.authenticated = true;
                ctx.identity = Some((id, secret.into()));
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
            crate::rpc::call(&self.core, id, name, Value::Array(args)).await
        } else {
            ssdb_core::dispatch::dispatch(&self.core, name, &args).await
        }
    }
    async fn execute(&self, ctx: &mut Context, command: &Command) -> Reply {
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
            if !self
                .auth
                .authenticate(&ctx.ip.ip().to_string(), Some(id), secret)
                .is_ok_and(|v| v.as_deref() == Some(id))
            {
                ctx.authenticated = false;
                ctx.identity = None;
            }
        }
        if !ctx.authenticated && !matches!(name.as_str(), "AUTH" | "HELLO" | "QUIT" | "RESET") {
            return Reply::error("NOAUTH Authentication required.");
        }
        match name.as_str() {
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
                            if !(self.password.is_none() && text(at + 1) == "default")
                                && !self.sign_in(ctx, text(at + 1), text(at + 2))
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
            _ => {
                let _guard = self.gate.lock().await;
                match self.data_command(ctx, &name, args).await {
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
        let mut ctx = Context {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            protocol: 2,
            authenticated: self.password.is_none(),
            name: None,
            lib_name: String::new(),
            lib_version: String::new(),
            identity: None,
            ip,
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
                    self.execute(&mut ctx, &command)
                        .await
                        .encode(ctx.protocol, &mut output);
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
                    let n = tokio::select! {_=stop.changed()=>break,r=stream.read(&mut chunk)=>r?};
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
    let server = Server {
        core,
        auth,
        password: config
            .resp_password
            .filter(|s| !s.is_empty())
            .map(Arc::from),
        gate: Default::default(),
    };
    let mut connections = tokio::task::JoinSet::new();
    while !*stop.borrow() {
        tokio::select! {
            _=stop.changed()=>break,
            accepted=listener.accept()=>{let(stream,ip)=accepted?;let server=server.clone();let rx=stop.clone();connections.spawn(async move{let _=server.connection(stream,ip,rx).await;});},
            _=connections.join_next(),if !connections.is_empty()=>{},
        }
    }
    while connections.join_next().await.is_some() {}
    Ok(())
}
