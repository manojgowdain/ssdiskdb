//! Public REST data API. Every data call passes through authenticated scope.
use crate::access::Caller;
use crate::{http::HttpState, rpc};
use axum::{
    body::Bytes,
    extract::{ConnectInfo, OriginalUri, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use ssdb_core::{
    core::CoreError,
    js_json,
    value::{Value, base64_decode},
};
use std::{net::SocketAddr, sync::OnceLock};
type RestResult<T> = Result<T, (StatusCode, String)>;
fn error(code: StatusCode, message: impl Into<String>) -> (StatusCode, String) {
    (code, message.into())
}
fn bad(message: impl Into<String>) -> (StatusCode, String) {
    error(StatusCode::BAD_REQUEST, message)
}
fn core_error(e: CoreError) -> (StatusCode, String) {
    let status = crate::errors::status(&e, true);
    error(status, e.message())
}
fn json(value: Value) -> Response {
    (
        [
            (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        js_json::stringify(&plain(&value)),
    )
        .into_response()
}
fn plain(value: &Value) -> js_json::JsValue {
    match value {
        Value::Undefined => js_json::JsValue::Null,
        Value::Array(a) => js_json::JsValue::Array(a.iter().map(plain).collect()),
        Value::Object(o) => {
            if o.iter().any(|(k, _)| k == "$ssdb") {
                return value.to_wire();
            }
            js_json::JsValue::Object(js_json::JsObject::from_entries(
                o.iter()
                    .filter(|(_, v)| *v != Value::Undefined)
                    .map(|(k, v)| (k.clone(), plain(v)))
                    .collect(),
            ))
        }
        _ => value.to_wire(),
    }
}
fn object(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Object(entries.into_iter().map(|(k, v)| (k.into(), v)).collect())
}
fn string(s: impl Into<String>) -> Value {
    Value::String(s.into())
}
fn spec() -> &'static serde_json::Value {
    static SPEC: OnceLock<serde_json::Value> = OnceLock::new();
    SPEC.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../api-spec/openapi.json")).unwrap()
    })
}
fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}
fn credentials(headers: &HeaderMap) -> (Option<String>, Option<String>) {
    let id = header_text(headers, "x-server-id").map(str::to_owned);
    if let Some((scheme, secret)) =
        header_text(headers, "authorization").and_then(|h| h.split_once(' '))
    {
        if scheme.eq_ignore_ascii_case("basic") {
            if let Ok(decoded) = String::from_utf8(base64_decode(secret)) {
                if let Some((id, key)) = decoded.split_once(':').filter(|(id, _)| !id.is_empty()) {
                    return (Some(id.into()), Some(key.into()));
                }
            }
        }
        if scheme.eq_ignore_ascii_case("bearer") {
            return (id, Some(secret.trim().into()));
        }
    }
    (id, header_text(headers, "x-api-key").map(str::to_owned))
}
fn decode_segment(segment: &str) -> RestResult<String> {
    let bytes = segment.as_bytes();
    for (i, b) in bytes.iter().enumerate() {
        if *b == b'%'
            && !(bytes.get(i + 1).is_some_and(u8::is_ascii_hexdigit)
                && bytes.get(i + 2).is_some_and(u8::is_ascii_hexdigit))
        {
            return Err(bad("The path is not valid percent-encoding"));
        }
    }
    percent_encoding::percent_decode_str(segment)
        .decode_utf8()
        .map(|s| s.into_owned())
        .map_err(|_| bad("The path is not valid percent-encoding"))
}
fn parse(body: &str, what: &str) -> RestResult<js_json::JsValue> {
    js_json::parse(body).map_err(|_| bad(format!("{what} is not valid JSON")))
}
fn typed(text: &str, number: bool) -> Value {
    if number
        && text
            .chars()
            .all(|c| c.is_ascii_digit() || c == '-' || c == '.')
    {
        if let Ok(n) = text.parse() {
            return Value::Number(n);
        }
    }
    string(text)
}
fn get_args(name: &str, segments: &[String], query: &[(String, String)]) -> RestResult<Value> {
    if let Some((_, raw)) = query.iter().find(|(k, _)| k == "args") {
        let args = Value::from_wire(parse(raw, "args")?);
        if !matches!(args, Value::Array(_)) {
            return Err(bad("args must be a JSON array"));
        }
        return Ok(args);
    }
    let example = &spec()["paths"][format!("/v1/{name}")]["post"]["requestBody"]["content"]["application/json"]
        ["example"];
    let mut args: Vec<_> = segments
        .iter()
        .enumerate()
        .map(|(i, s)| typed(s, example[i].is_number()))
        .collect();
    if example[args.len()].is_object() && !query.is_empty() {
        let like = &example[args.len()];
        args.push(Value::Object(
            query
                .iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        match v.as_str() {
                            "true" => Value::Bool(true),
                            "false" => Value::Bool(false),
                            _ => typed(
                                v,
                                like[k].is_number()
                                    || (like[k].is_null()
                                        && k != "cursor"
                                        && v.bytes().all(|b| b.is_ascii_digit())),
                            ),
                        },
                    )
                })
                .collect(),
        ));
    }
    Ok(Value::Array(args))
}
async fn call(state: &HttpState, id: &Caller, name: &str, args: Vec<Value>) -> RestResult<Value> {
    rpc::call(&state.core, id, name, Value::Array(args))
        .await
        .map_err(core_error)
}
async fn key_resource(
    state: &HttpState,
    id: &Caller,
    key: &str,
    method: &Method,
    query: &[(String, String)],
    headers: &HeaderMap,
    body: &Bytes,
) -> RestResult<Response> {
    let k = string(key);
    if method == Method::DELETE {
        let deleted = call(state, id, "del", vec![k]).await? == Value::Number(1.);
        return Ok(json(object([("deleted", Value::Bool(deleted))])));
    }
    if method == Method::PUT {
        let content = header_text(headers, "content-type")
            .unwrap_or("")
            .to_ascii_lowercase();
        let value = if content.contains("json") {
            Value::from_js(parse(&String::from_utf8_lossy(body), "The body")?)
        } else if content.starts_with("text/")
            || content.is_empty()
            || content.starts_with("application/x-www-form-urlencoded")
        {
            string(String::from_utf8_lossy(body))
        } else {
            Value::Bytes(body.to_vec())
        };
        let mut args = vec![k, value];
        if let Some((_, ttl)) = query.iter().find(|(k, _)| k == "ttl") {
            let n = ttl
                .parse::<u64>()
                .ok()
                .filter(|n| *n > 0 && *n <= 9007199254740991 && n.to_string() == *ttl)
                .ok_or_else(|| bad("ttl must be a whole number of milliseconds, 1 or more"))?;
            args.push(object([("ttl", Value::Number(n as f64))]));
        }
        call(state, id, "set", args).await?;
        return Ok(json(object([("ok", Value::Bool(true))])));
    }
    if method != Method::GET {
        return Err(error(
            StatusCode::METHOD_NOT_ALLOWED,
            "Use GET, PUT or DELETE",
        ));
    }
    let Value::String(kind) = call(state, id, "type", vec![k.clone()]).await? else {
        return Err(bad("Invalid key type"));
    };
    let (op, args) = match kind.as_str() {
        "none" => return Err(error(StatusCode::NOT_FOUND, "There is no such key")),
        "string" => ("get", vec![k.clone()]),
        "hash" => ("hgetall", vec![k.clone()]),
        "zset" => (
            "zrange",
            vec![
                k.clone(),
                Value::Number(0.),
                Value::Number(-1.),
                object([("withScores", Value::Bool(true))]),
            ],
        ),
        "list" => (
            "lrange",
            vec![k.clone(), Value::Number(0.), Value::Number(-1.)],
        ),
        "set" => ("smembers", vec![k.clone()]),
        "stream" => ("xrange", vec![k.clone()]),
        "json" => ("jsonget", vec![k.clone()]),
        _ => return Err(bad(format!("Use the {kind} operations to read this key"))),
    };
    let value = call(state, id, op, args).await?;
    let ttl = call(state, id, "ttl", vec![k.clone()]).await?;
    if let Value::Bytes(bytes) = value {
        let mut response = (
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response();
        if let Value::Number(n) = ttl {
            response
                .headers_mut()
                .insert("x-ssdiskdb-ttl", n.to_string().parse().unwrap());
        }
        return Ok(response);
    }
    let ttl = if matches!(ttl,Value::Number(n) if n<0.) {
        Value::Null
    } else {
        ttl
    };
    Ok(json(object([
        ("key", k),
        ("type", string(kind)),
        ("ttl", ttl),
        ("value", value),
    ])))
}
async fn execute(
    state: &HttpState,
    ip: SocketAddr,
    uri: &axum::http::Uri,
    method: &Method,
    headers: &HeaderMap,
    body: &Bytes,
) -> RestResult<Response> {
    let path = uri.path().strip_prefix("/v1").unwrap_or("");
    let segments: Vec<_> = path
        .strip_prefix('/')
        .unwrap_or(path)
        .split('/')
        .map(decode_segment)
        .collect::<RestResult<_>>()?;
    let name = segments.first().map_or("", String::as_str);
    if method == Method::GET && (name.is_empty() || name == "openapi.json") {
        if name == "openapi.json" {
            return Ok((
                [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
                include_str!("../../../../api-spec/openapi.json"),
            )
                .into_response());
        }
        let entries:Vec<_>=crate::catalog::data_operations().map(|op|serde_json::json!({"name":op.name,"methods":if op.read_only{vec!["GET","POST"]}else{vec!["POST"]},"category":if let Some(c)=crate::added::category(&op.name){serde_json::json!(c)}else{spec()["paths"][format!("/v1/{}",op.name)]["post"]["tags"][0].clone()},"example":if crate::added::category(&op.name).is_some(){serde_json::from_str(crate::added::example(&op.name)).unwrap_or_default()}else{spec()["paths"][format!("/v1/{}",op.name)]["post"]["requestBody"]["content"]["application/json"]["example"].clone()}})).collect();
        return Ok(axum::Json(serde_json::json!({"documentation":"https://ssdiskdb.manojgowda.in/docs/rest-api/","openapi":"/v1/openapi.json","operations":entries})).into_response());
    }
    let (claim, key) = credentials(headers);
    let key=key.filter(|s|!s.is_empty()).ok_or_else(||error(StatusCode::UNAUTHORIZED,"Send your server ID and API key: Authorization: Bearer <api-key> with X-Server-Id, or Basic authentication"))?;
    let id = state
        .auth
        .authorize(&ip.ip().to_string(), claim.as_deref(), &key)
        .map_err(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Authentication unavailable",
            )
        })?
        .ok_or_else(|| {
            error(
                StatusCode::FORBIDDEN,
                "This server ID and API key are not allowed",
            )
        })?;
    id.check_rate().map_err(core_error)?;
    let query: Vec<_> = url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
        .into_owned()
        .collect();
    if matches!(name, "publish" | "request" | "subscribe") && segments.len() == 1 {
        return pubsub(state, &id, name, method, &query, body).await;
    }
    if name == "kv" {
        let key = segments[1..].join("/");
        if key.is_empty() {
            return Err(bad("Name a key: /v1/kv/<key>"));
        }
        return key_resource(state, &id, &key, method, &query, headers, body).await;
    }
    let op = crate::catalog::find_data(name).ok_or_else(|| {
        error(
            StatusCode::NOT_FOUND,
            format!("There is no operation called {name}. GET /v1 lists them."),
        )
    })?;
    let args = if method == Method::GET {
        if !op.read_only {
            return Err(error(
                StatusCode::METHOD_NOT_ALLOWED,
                format!("{name} changes data: send it with POST"),
            ));
        }
        get_args(name, &segments[1..], &query)?
    } else if method == Method::POST {
        let body = std::str::from_utf8(body).map_err(|_| bad("The body is not valid JSON"))?;
        let args = if body.trim().is_empty() {
            Value::Array(vec![])
        } else {
            Value::from_wire(parse(body, "The body")?)
        };
        if !matches!(args, Value::Array(_)) {
            return Err(bad("The body must be a JSON array of arguments"));
        }
        args
    } else {
        return Err(error(StatusCode::METHOD_NOT_ALLOWED, "Use GET or POST"));
    };
    let value = rpc::call(&state.core, &id, name, args)
        .await
        .map_err(core_error)?;
    Ok(json(object([(
        "result",
        if value == Value::Undefined {
            Value::Null
        } else {
            value
        },
    )])))
}
fn pubsub_error(e: ssdb_core::pubsub::PubSubError) -> (StatusCode, String) {
    use ssdb_core::pubsub::PubSubError::*;
    let code = match e {
        InvalidSubject(_) => StatusCode::BAD_REQUEST,
        NoResponders => StatusCode::SERVICE_UNAVAILABLE,
        Timeout => StatusCode::GATEWAY_TIMEOUT,
    };
    error(code, e.to_string())
}
/// A pub/sub message as JSON: text when the payload is UTF-8, else base64.
fn pubsub_json(m: ssdb_core::pubsub::Message) -> serde_json::Value {
    use base64::Engine;
    let (message, encoding) = match String::from_utf8(m.payload) {
        Ok(text) => (text, "utf8"),
        Err(e) => (
            base64::engine::general_purpose::STANDARD.encode(e.into_bytes()),
            "base64",
        ),
    };
    let mut out = serde_json::json!({"subject":m.channel,"message":message,"encoding":encoding});
    if let Some(reply_to) = m.reply_to {
        out["replyTo"] = reply_to.into();
    }
    out
}
/// `POST /v1/publish`, `POST /v1/request` and `GET /v1/subscribe` (SSE).
async fn pubsub(
    state: &HttpState,
    id: &Caller,
    name: &str,
    method: &Method,
    query: &[(String, String)],
    body: &Bytes,
) -> RestResult<Response> {
    use axum::response::sse::{Event, KeepAlive, Sse};
    use base64::Engine;
    let allowed = if name == "subscribe" {
        id.rules.check_subscribe()
    } else {
        id.rules.check_publish()
    };
    allowed.map_err(core_error)?;
    let namespace = ssdb_core::keys::server_namespace_prefix(&id.id);
    if name == "subscribe" {
        if method != Method::GET {
            return Err(error(
                StatusCode::METHOD_NOT_ALLOWED,
                "subscribe is a GET event stream: GET /v1/subscribe?subject=<subject>",
            ));
        }
        let subjects: Vec<String> = query
            .iter()
            .filter(|(k, _)| k == "subject")
            .map(|(_, v)| v.clone())
            .collect();
        let mut subscription = state
            .core
            .subscribe_subjects(&namespace, &subjects)
            .map_err(pubsub_error)?;
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Event, std::convert::Infallible>>(128);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tx.closed() => return,
                    m = subscription.recv() => match m {
                        Some(m) => {
                            let event = Event::default().event("message").data(pubsub_json(m).to_string());
                            if tx.send(Ok(event)).await.is_err() {
                                return;
                            }
                        }
                        None => break,
                    },
                }
            }
            if subscription.closed() == Some(ssdb_core::pubsub::Closed::SlowConsumer) {
                let event = Event::default()
                    .event("error")
                    .data(r#"{"error":"slow consumer: the subscriber fell too far behind"}"#);
                let _ = tx.send(Ok(event)).await;
            }
        });
        let mut response = Sse::new(tokio_stream::wrappers::ReceiverStream::new(rx))
            .keep_alive(
                KeepAlive::new()
                    .interval(std::time::Duration::from_secs(15))
                    .text("ping"),
            )
            .into_response();
        // Proxies such as nginx must not buffer the stream.
        response
            .headers_mut()
            .insert("x-accel-buffering", "no".parse().unwrap());
        return Ok(response);
    }
    if method != Method::POST {
        return Err(error(
            StatusCode::METHOD_NOT_ALLOWED,
            format!("{name} needs POST with a JSON body"),
        ));
    }
    let request: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| bad("The body is not valid JSON"))?;
    let text = |field: &str| request.get(field).and_then(serde_json::Value::as_str);
    let subject = text("subject")
        .ok_or_else(|| bad("Send a subject: {\"subject\":\"orders.new\",\"message\":\"...\"}"))?;
    let message = text("message").unwrap_or("");
    let payload = match text("encoding").unwrap_or("utf8") {
        "utf8" => message.as_bytes().to_vec(),
        "base64" => base64::engine::general_purpose::STANDARD
            .decode(message)
            .map_err(|_| bad("message is not valid base64"))?,
        _ => return Err(bad("encoding must be utf8 or base64")),
    };
    if name == "publish" {
        let receivers = state
            .core
            .publish_subject(&namespace, subject, payload, text("replyTo"))
            .map_err(pubsub_error)?;
        return Ok(axum::Json(serde_json::json!({"receivers":receivers})).into_response());
    }
    let timeout = match request.get("timeoutMs") {
        None | Some(serde_json::Value::Null) => None,
        Some(v) => Some(std::time::Duration::from_millis(
            v.as_u64()
                .filter(|ms| *ms > 0)
                .ok_or_else(|| bad("timeoutMs must be a positive whole number"))?,
        )),
    };
    let reply = state
        .core
        .request(&namespace, subject, payload, timeout)
        .await
        .map_err(pubsub_error)?;
    Ok(axum::Json(pubsub_json(reply)).into_response())
}
/// Handle REST request and configured CORS policy.
pub(crate) async fn rest(
    State(state): State<HttpState>,
    ConnectInfo(ip): ConnectInfo<SocketAddr>,
    OriginalUri(uri): OriginalUri,
    method: Method,
    headers: HeaderMap,
    body: Result<Bytes, axum::extract::rejection::BytesRejection>,
) -> Response {
    let body = match body {
        Ok(body) => body,
        Err(_) => {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                axum::Json(serde_json::json!({"error":"The request body is larger than 16 MiB"})),
            )
                .into_response();
        }
    };
    let method = if method == Method::HEAD {
        Method::GET
    } else {
        method
    };
    let origin = header_text(&headers, "origin");
    let allowed = origin.filter(|o| state.origins.iter().any(|allow| allow == o));
    let mut response = if method == Method::OPTIONS {
        if allowed.is_some() {
            StatusCode::NO_CONTENT.into_response()
        } else {
            StatusCode::FORBIDDEN.into_response()
        }
    } else {
        match execute(&state, ip, &uri, &method, &headers, &body).await {
            Ok(r) => r,
            Err((code, msg)) => {
                (code, axum::Json(serde_json::json!({"error":msg}))).into_response()
            }
        }
    };
    if let Some(origin) = allowed {
        add_cors(response.headers_mut(), origin);
    }
    response
}
/// The CORS headers for an allowed origin (`--cors-origins`), on /v1 and /api.
pub(crate) fn add_cors(h: &mut HeaderMap, origin: &str) {
    if let Ok(value) = origin.parse() {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
    }
    h.insert(header::VARY, "Origin".parse().unwrap());
    h.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        "GET, POST, PUT, DELETE, OPTIONS".parse().unwrap(),
    );
    h.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        "Authorization, Content-Type, X-API-Key, X-Server-Id"
            .parse()
            .unwrap(),
    );
}

#[cfg(test)]
mod pubsub_tests {
    use crate::auth::AuthStore;
    use ssdb_core::core::Core;
    use ssdb_storage::LevelStorage;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::{Duration, timeout};

    const BASIC_S1: &str = "Authorization: Basic czE6a2V5LW9uZQ=="; // s1:key-one

    async fn start() -> (
        std::net::SocketAddr,
        Arc<Core<LevelStorage>>,
        tempfile::TempDir,
    ) {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(
            Core::<LevelStorage>::open_level(dir.path(), Default::default(), Default::default())
                .await
                .unwrap(),
        );
        let auth = Arc::new(AuthStore::open(dir.path()).unwrap());
        auth.upsert_server("s1", "key-one", "allowed", 0).unwrap();
        let app = crate::http::router(
            core.clone(),
            None,
            auth,
            vec!["https://app.example".into()],
            Default::default(),
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await
        });
        (address, core, dir)
    }
    async fn call(address: std::net::SocketAddr, request: String) -> (u16, String) {
        let mut s = TcpStream::connect(address).await.unwrap();
        s.write_all(request.as_bytes()).await.unwrap();
        let mut out = String::new();
        timeout(Duration::from_secs(10), s.read_to_string(&mut out))
            .await
            .unwrap()
            .unwrap();
        let code = out[9..12].parse().unwrap();
        let body = out
            .split_once("\r\n\r\n")
            .map_or("", |(_, b)| b)
            .to_string();
        (code, body)
    }
    fn post(path: &str, auth: &str, body: &str) -> String {
        format!(
            "POST {path} HTTP/1.1\r\nHost: x\r\n{auth}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }
    async fn sse(address: std::net::SocketAddr, query: &str) -> TcpStream {
        let mut s = TcpStream::connect(address).await.unwrap();
        s.write_all(
            format!("GET /v1/subscribe?{query} HTTP/1.1\r\nHost: x\r\n{BASIC_S1}\r\nOrigin: https://app.example\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
        s
    }
    async fn read_until(s: &mut TcpStream, needle: &str) -> String {
        let mut seen = vec![];
        let mut chunk = [0; 4096];
        timeout(Duration::from_secs(5), async {
            while !String::from_utf8_lossy(&seen).contains(needle) {
                let n = s.read(&mut chunk).await.unwrap();
                assert!(n > 0, "closed: {}", String::from_utf8_lossy(&seen));
                seen.extend(&chunk[..n]);
            }
        })
        .await
        .unwrap_or_else(|_| panic!("no {needle:?} in {:?}", String::from_utf8_lossy(&seen)));
        String::from_utf8_lossy(&seen).into_owned()
    }
    async fn wait_listeners(core: &Core<LevelStorage>, n: u64) {
        timeout(Duration::from_secs(5), async {
            while core.pubsub_stats().subscriptions != n {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("listener count");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn sse_receives_rest_and_core_messages() {
        let (address, core, _dir) = start().await;
        let mut stream = sse(address, "subject=orders.*&subject=audit.%3E").await;
        let head = read_until(&mut stream, "\r\n\r\n").await;
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(head.contains("content-type: text/event-stream"), "{head}");
        assert!(
            head.contains("access-control-allow-origin: https://app.example"),
            "{head}"
        );
        wait_listeners(&core, 1).await;
        let (code, body) = call(
            address,
            post(
                "/v1/publish",
                BASIC_S1,
                r#"{"subject":"orders.new","message":"hello"}"#,
            ),
        )
        .await;
        assert_eq!((code, body.as_str()), (200, r#"{"receivers":1}"#));
        read_until(
            &mut stream,
            r#"data: {"encoding":"utf8","message":"hello","subject":"orders.new"}"#,
        )
        .await;
        // Binary payloads travel as base64 both ways; the same broker as RESP.
        let (code, _) = call(
            address,
            post(
                "/v1/publish",
                BASIC_S1,
                r#"{"subject":"audit.eu.x","message":"AP8=","encoding":"base64"}"#,
            ),
        )
        .await;
        assert_eq!(code, 200);
        read_until(
            &mut stream,
            r#""encoding":"base64","message":"AP8=","subject":"audit.eu.x""#,
        )
        .await;
        let raw = ssdb_core::keys::server_namespace_prefix("s1") + "orders.core";
        core.publish_message(&raw, b"from resp".to_vec(), None);
        read_until(
            &mut stream,
            r#""message":"from resp","subject":"orders.core""#,
        )
        .await;
        // Closing the stream drops the listener.
        drop(stream);
        wait_listeners(&core, 0).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn errors_auth_and_preflight() {
        let (address, _core, _dir) = start().await;
        let (code, _) = call(
            address,
            post(
                "/v1/publish",
                "X-Nothing: 1",
                r#"{"subject":"a","message":"b"}"#,
            ),
        )
        .await;
        assert_eq!(code, 401);
        let (code, body) = call(
            address,
            post(
                "/v1/publish",
                BASIC_S1,
                r#"{"subject":"a.*","message":"b"}"#,
            ),
        )
        .await;
        assert_eq!(code, 400, "{body}");
        let (code, _) = call(address, post("/v1/publish", BASIC_S1, r#"{"message":"b"}"#)).await;
        assert_eq!(code, 400);
        let (code, _) = call(
            address,
            post(
                "/v1/publish",
                BASIC_S1,
                r#"{"subject":"a","message":"%%","encoding":"base64"}"#,
            ),
        )
        .await;
        assert_eq!(code, 400);
        let (code, _) = call(address, post("/v1/subscribe", BASIC_S1, "{}")).await;
        assert_eq!(code, 405);
        let (code, _) = call(
            address,
            format!(
                "GET /v1/subscribe HTTP/1.1\r\nHost: x\r\n{BASIC_S1}\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert_eq!(code, 400);
        let (code, body) = call(address, format!("GET /v1/subscribe?subject=a..b HTTP/1.1\r\nHost: x\r\n{BASIC_S1}\r\nConnection: close\r\n\r\n")).await;
        assert_eq!(code, 400, "{body}");
        let (code, body) = call(
            address,
            post(
                "/v1/request",
                BASIC_S1,
                r#"{"subject":"svc.none","message":"x"}"#,
            ),
        )
        .await;
        assert_eq!(
            (code, body.contains("no responders")),
            (503, true),
            "{body}"
        );
        let (code, _) = call(address, "OPTIONS /v1/subscribe HTTP/1.1\r\nHost: x\r\nOrigin: https://app.example\r\nAccess-Control-Request-Method: GET\r\nConnection: close\r\n\r\n".into()).await;
        assert_eq!(code, 204);
        let (code, _) = call(address, "OPTIONS /v1/subscribe HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\nAccess-Control-Request-Method: GET\r\nConnection: close\r\n\r\n".into()).await;
        assert_eq!(code, 403);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn request_reply_over_rest_and_stats() {
        let (address, core, _dir) = start().await;
        let ns = ssdb_core::keys::server_namespace_prefix("s1");
        let mut svc = core.subscribe_subjects(&ns, &["svc.echo".into()]).unwrap();
        let responder = {
            let core = core.clone();
            let ns = ns.clone();
            tokio::spawn(async move {
                let m = svc.recv().await.unwrap();
                core.publish_subject(&ns, &m.reply_to.unwrap(), b"pong".to_vec(), None)
                    .unwrap();
                svc
            })
        };
        let (code, body) = call(
            address,
            post(
                "/v1/request",
                BASIC_S1,
                r#"{"subject":"svc.echo","message":"ping","timeoutMs":2000}"#,
            ),
        )
        .await;
        assert_eq!(code, 200, "{body}");
        assert!(body.contains(r#""message":"pong""#), "{body}");
        let _svc = responder.await.unwrap();
        let (code, body) = call(
            address,
            post(
                "/v1/request",
                BASIC_S1,
                r#"{"subject":"svc.echo","message":"ping","timeoutMs":100}"#,
            ),
        )
        .await;
        assert_eq!(code, 504, "{body}");
        let (code, _) = call(
            address,
            post(
                "/v1/request",
                BASIC_S1,
                r#"{"subject":"svc.echo","timeoutMs":-1}"#,
            ),
        )
        .await;
        assert_eq!(code, 400);
        let (code, body) = call(address, post("/v1/stats", BASIC_S1, "[]")).await;
        assert_eq!(code, 200);
        assert!(body.contains(r#""pubSub":{"published":3,"#), "{body}");
        assert!(body.contains(r#""requestTimeouts":1"#), "{body}");
    }
}
