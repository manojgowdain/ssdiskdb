//! Public HTTP health and Prometheus endpoint.
use axum::{
    Router,
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use sha2::{Digest, Sha256};
use ssdb_core::{core::Core, value::Value};
use ssdb_storage::LevelStorage;
use std::sync::Arc;
use subtle::ConstantTimeEq;

pub(crate) type Activity = Arc<std::sync::Mutex<std::collections::HashMap<String, u64>>>;
#[derive(Clone)]
pub(crate) struct HttpState {
    pub(crate) core: Arc<Core<LevelStorage>>,
    token: Option<Arc<str>>,
    pub(crate) origins: Arc<Vec<String>>,
    pub(crate) auth: Arc<crate::auth::AuthStore>,
    heartbeats: Activity,
}
/// Public router, shared by HTTP and HTTPS.
pub(crate) fn router(
    core: Arc<Core<LevelStorage>>,
    token: Option<String>,
    auth: Arc<crate::auth::AuthStore>,
    origins: Vec<String>,
    heartbeats: Activity,
) -> Router {
    let state = HttpState {
        core,
        auth,
        origins: Arc::new(origins),
        heartbeats,
        token: token.filter(|s| !s.is_empty()).map(Arc::from),
    };
    // The HTTP transport of the SDKs; browsers reach it with CORS, as /v1.
    let api = Router::new()
        .route("/api/handshake", get(handshake))
        .route("/api/heartbeat", post(heartbeat))
        .route("/api/rpc", post(rpc))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            api_cors,
        ));
    Router::new()
        .route("/v1/", axum::routing::any(crate::rest::rest))
        .route("/v1", axum::routing::any(crate::rest::rest))
        .route("/v1/{*path}", axum::routing::any(crate::rest::rest))
        .route("/health", get(health))
        .route("/metrics", get(metrics))
        .merge(api)
        .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024))
        .layer(axum::middleware::from_fn(crate::request_tracing::http))
        .with_state(state)
}
/// CORS for /api: a preflight from an allowed origin gets 204 (403 from any
/// other origin), and answers to an allowed origin carry the CORS headers.
async fn api_cors(
    State(state): State<HttpState>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let origin = request
        .headers()
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let allowed = origin.filter(|o| state.origins.iter().any(|allow| allow == o));
    let mut response = if request.method() == axum::http::Method::OPTIONS {
        if allowed.is_some() {
            StatusCode::NO_CONTENT.into_response()
        } else {
            StatusCode::FORBIDDEN.into_response()
        }
    } else {
        next.run(request).await
    };
    if let Some(origin) = allowed {
        crate::rest::add_cors(response.headers_mut(), &origin);
    }
    response
}
async fn health(State(state): State<HttpState>) -> Response {
    let status = match state.core.health().await {
        Ok(Value::Object(fields)) => fields
            .into_iter()
            .find_map(|(name, value)| {
                if name == "status" {
                    if let Value::String(s) = value {
                        Some(s)
                    } else {
                        None
                    }
                } else {
                    None
                }
            })
            .unwrap_or_else(|| "error".into()),
        _ => "error".into(),
    };
    let code = if status == "error" {
        StatusCode::SERVICE_UNAVAILABLE
    } else {
        StatusCode::OK
    };
    (code,axum::Json(serde_json::json!({"status":status,"service":"ssdiskdb","server_version":crate::VERSION,"api_versions":["v1"]}))).into_response()
}
async fn metrics(State(state): State<HttpState>, headers: HeaderMap) -> Response {
    let allowed = state
        .token
        .as_ref()
        .zip(
            headers
                .get(header::AUTHORIZATION)
                .and_then(|h| h.to_str().ok())
                .and_then(|s| s.strip_prefix("Bearer ")),
        )
        .is_some_and(|(expected, provided)| {
            bool::from(
                Sha256::digest(expected.as_bytes()).ct_eq(&Sha256::digest(provided.as_bytes())),
            )
        });
    if !allowed {
        return (StatusCode::UNAUTHORIZED,[(header::WWW_AUTHENTICATE,"Bearer")],axum::Json(serde_json::json!({"error":"Metrics need Authorization: Bearer <SSDISKDB_METRICS_TOKEN>"}))).into_response();
    }
    match state.core.metrics_text().await {
        Ok(body) => (
            [(
                header::CONTENT_TYPE,
                "text/plain; version=0.0.4; charset=utf-8",
            )],
            body,
        )
            .into_response(),
        Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            axum::Json(serde_json::json!({"error":"Metrics unavailable"})),
        )
            .into_response(),
    }
}

fn field<'a>(
    v: &'a ssdb_core::js_json::JsValue,
    key: &str,
) -> Option<&'a ssdb_core::js_json::JsValue> {
    match v {
        ssdb_core::js_json::JsValue::Object(o) => o.get(key),
        _ => None,
    }
}
fn text(v: Option<&ssdb_core::js_json::JsValue>) -> Option<&str> {
    match v {
        Some(ssdb_core::js_json::JsValue::String(s)) => Some(s),
        _ => None,
    }
}
fn identity(
    state: &HttpState,
    ip: std::net::SocketAddr,
    headers: &HeaderMap,
    claim: Option<&str>,
) -> Option<crate::access::Caller> {
    let key = headers.get("x-api-key").and_then(|h| h.to_str().ok())?;
    state
        .auth
        .authorize(&ip.ip().to_string(), claim, key)
        .ok()
        .flatten()
}
/// The server ID for the handshake and heartbeat, which do not count
/// against the key's request limit.
fn known(
    state: &HttpState,
    ip: std::net::SocketAddr,
    headers: &HeaderMap,
    claim: Option<&str>,
) -> Option<String> {
    let key = headers.get("x-api-key").and_then(|h| h.to_str().ok())?;
    state
        .auth
        .authenticate(&ip.ip().to_string(), claim, key)
        .ok()
        .flatten()
}
fn claim(headers: &HeaderMap) -> Option<&str> {
    headers.get("x-server-id").and_then(|h| h.to_str().ok())
}
async fn handshake(
    State(state): State<HttpState>,
    ConnectInfo(ip): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if known(&state, ip, &headers, claim(&headers)).is_none() {
        return (
            StatusCode::FORBIDDEN,
            "Forbidden: Invalid API Key or Server ID",
        )
            .into_response();
    }
    axum::Json(serde_json::json!({"status":"ok","message":"Handshake successful","server_version":crate::VERSION,"api_versions":["v1"]})).into_response()
}
async fn heartbeat(
    State(state): State<HttpState>,
    ConnectInfo(ip): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let request = match crate::errors::parse(&String::from_utf8_lossy(&body)) {
        Ok(v) => v,
        Err(e) => return (StatusCode::BAD_REQUEST, format!("Error: {e}")).into_response(),
    };
    let Some(id) = known(&state, ip, &headers, text(field(&request, "serverId"))) else {
        return (
            StatusCode::FORBIDDEN,
            "Forbidden: Client server not allowed",
        )
            .into_response();
    };
    let now = state.core.now();
    let mut activity = state.heartbeats.lock().unwrap();
    activity.insert(id, now);
    activity.insert(ip.ip().to_string(), now);
    axum::Json(serde_json::json!({"status":"ok"})).into_response()
}
async fn rpc(
    State(state): State<HttpState>,
    ConnectInfo(ip): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let request = match crate::errors::parse(&String::from_utf8_lossy(&body)) {
        Ok(v) => v,
        Err(e) => return (StatusCode::BAD_REQUEST, format!("RPC Error: {e}")).into_response(),
    };
    let Some(id) = identity(&state, ip, &headers, claim(&headers)) else {
        return (
            StatusCode::FORBIDDEN,
            "Forbidden: Client server not allowed",
        )
            .into_response();
    };
    let name = text(field(&request, "action")).unwrap_or("undefined");
    let tagged = matches!(
        field(&request, "wire"),
        Some(ssdb_core::js_json::JsValue::Number(2.0))
    );
    let args = field(&request, "args")
        .cloned()
        .map_or(Value::Undefined, |v| {
            if tagged {
                Value::from_wire(v)
            } else {
                Value::from_js(v)
            }
        });
    match crate::rpc::call(&state.core, &id, name, args).await {
        Ok(value) => {
            let encoded = if tagged {
                Some(crate::wire::encode(&value))
            } else {
                value
                    .to_storage_js()
                    .map(|v| ssdb_core::js_json::stringify(&v))
            };
            let result = encoded.map_or_else(|| "{}".into(), |s| format!("{{\"result\":{s}}}"));
            ([(header::CONTENT_TYPE, "application/json")], result).into_response()
        }
        Err(e) => {
            let code = crate::errors::status(&e, false);
            (code, format!("RPC Error: {}", e.message())).into_response()
        }
    }
}
