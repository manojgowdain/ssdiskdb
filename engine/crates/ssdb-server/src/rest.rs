//! Public REST data API. Every data call passes through authenticated scope.
use crate::{catalog::catalog, http::HttpState, rpc};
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
async fn call(state: &HttpState, id: &str, name: &str, args: Vec<Value>) -> RestResult<Value> {
    rpc::call(&state.core, id, name, Value::Array(args))
        .await
        .map_err(core_error)
}
async fn key_resource(
    state: &HttpState,
    id: &str,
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
        let entries:Vec<_>=catalog().data.iter().map(|op|serde_json::json!({"name":op.name,"methods":if op.read_only{vec!["GET","POST"]}else{vec!["POST"]},"category":spec()["paths"][format!("/v1/{}",op.name)]["post"]["tags"][0],"example":spec()["paths"][format!("/v1/{}",op.name)]["post"]["requestBody"]["content"]["application/json"]["example"]})).collect();
        return Ok(axum::Json(serde_json::json!({"documentation":"https://ssdiskdb.js.org/rest-api/","openapi":"/v1/openapi.json","operations":entries})).into_response());
    }
    let (claim, key) = credentials(headers);
    let key=key.filter(|s|!s.is_empty()).ok_or_else(||error(StatusCode::UNAUTHORIZED,"Send your server ID and API key: Authorization: Bearer <api-key> with X-Server-Id, or Basic authentication"))?;
    let id = state
        .auth
        .authenticate(&ip.ip().to_string(), claim.as_deref(), &key)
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
    let query: Vec<_> = url::form_urlencoded::parse(uri.query().unwrap_or("").as_bytes())
        .into_owned()
        .collect();
    if name == "kv" {
        let key = segments[1..].join("/");
        if key.is_empty() {
            return Err(bad("Name a key: /v1/kv/<key>"));
        }
        return key_resource(state, &id, &key, method, &query, headers, body).await;
    }
    let op = catalog()
        .data
        .iter()
        .find(|op| op.name == name)
        .ok_or_else(|| {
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
        add_cors(response.headers_mut(), &origin);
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
