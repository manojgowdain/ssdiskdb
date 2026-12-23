//! Compatibility channel for the local 0.5 CLI.
// Compatibility calls share the admin service's tonic Status errors.
#![allow(clippy::result_large_err)]
use crate::admin::{
    AdminService,
    proto::{self, ss_disk_db_admin_server::SsDiskDbAdmin},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Value as JsonValue, json};
use sha2::{Digest, Sha256};
use ssdb_core::value::Value;
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tonic::{Request, Status};

#[derive(Clone)]
struct Control {
    service: AdminService,
    admin_token: Arc<str>,
    token: [u8; 32],
}

struct Endpoint {
    auth: Arc<crate::auth::AuthStore>,
    token: String,
}
impl Drop for Endpoint {
    fn drop(&mut self) {
        if let Err(e) = self.auth.clear_control_endpoint(&self.token) {
            tracing::warn!(error=%e,"Could not clear control endpoint");
        }
    }
}

pub(crate) async fn serve(
    listener: tokio::net::TcpListener,
    auth: Arc<crate::auth::AuthStore>,
    service: AdminService,
    admin_token: String,
    now: u64,
    mut stop: tokio::sync::watch::Receiver<bool>,
) -> std::io::Result<()> {
    use base64::Engine;
    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(std::io::Error::other)?;
    let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(random);
    auth.set_control_endpoint(listener.local_addr()?.port(), &token, now)
        .map_err(std::io::Error::other)?;
    let state = Control {
        service,
        admin_token: admin_token.into(),
        token: Sha256::digest(token.as_bytes()).into(),
    };
    let _endpoint = Endpoint { auth, token };
    let router = Router::new()
        .route("/call", post(call))
        .layer(axum::extract::DefaultBodyLimit::max(16 * 1024 * 1024))
        .layer(crate::trace::TraceLayer::Http)
        .with_state(state);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            if !*stop.borrow() {
                let _ = stop.changed().await;
            }
        })
        .await
}
fn error(code: StatusCode, message: impl Into<String>) -> Response {
    (code, Json(json!({"error":message.into()}))).into_response()
}
async fn call(
    State(state): State<Control>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let valid = headers
        .get("x-ssdiskdb-control-token")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|s| bool::from(state.token.ct_eq(&Sha256::digest(s.as_bytes())[..])));
    if !valid {
        return error(StatusCode::FORBIDDEN, "Invalid control token");
    }
    let payload = match crate::wire::decode(&String::from_utf8_lossy(&body)) {
        Ok(v) => v,
        Err(e) => return error(StatusCode::BAD_REQUEST, e.to_string()),
    };
    let Value::Object(fields) = payload else {
        return error(StatusCode::BAD_REQUEST, "Expected request object");
    };
    let get = |name: &str| fields.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    let name = match get("method") {
        Some(Value::String(s)) => s.as_str(),
        _ => return error(StatusCode::BAD_REQUEST, "Unknown operation"),
    };
    let Some(Value::Array(args)) = get("args") else {
        return error(StatusCode::BAD_REQUEST, "Arguments must be a JSON array");
    };
    let confirmed = matches!(get("confirmed"), Some(Value::Bool(true)));
    let result = if matches!(get("admin"), Some(Value::Bool(true))) {
        state.admin(name, args, confirmed).await
    } else {
        state
            .service
            .call_unscoped(state.request(proto::CallUnscopedRequest {
                method: name.into(),
                args_json: crate::wire::encode(&Value::Array(args.clone())),
                confirmed,
                read_only: false,
            }))
            .await
            .map(|r| r.into_inner().result_json)
    };
    match result {
        Ok(result) => (
            [(axum::http::header::CONTENT_TYPE, "application/json")],
            format!("{{\"result\":{result}}}"),
        )
            .into_response(),
        Err(e) => error(
            match e.code() {
                tonic::Code::InvalidArgument => StatusCode::BAD_REQUEST,
                tonic::Code::PermissionDenied => StatusCode::FORBIDDEN,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            },
            e.message(),
        ),
    }
}
impl Control {
    fn request<T>(&self, message: T) -> Request<T> {
        let mut r = Request::new(message);
        r.metadata_mut().insert(
            "authorization",
            format!("Bearer {}", self.admin_token)
                .parse()
                .expect("Valid local token"),
        );
        r
    }
    async fn admin(&self, name: &str, args: &[Value], confirmed: bool) -> Result<String, Status> {
        let arg = |i: usize| args.get(i).unwrap_or(&Value::Undefined);
        let text = |i: usize| match arg(i) {
            Value::String(s) => s.clone(),
            _ => String::new(),
        };
        let boolean = |i| matches!(arg(i), Value::Bool(true));
        let number = |i| match arg(i) {
            Value::Number(n) if n.is_finite() && *n >= 0. => *n as u32,
            _ => 0,
        };
        let object = |i| match arg(i) {
            Value::Object(_) => crate::wire::encode(arg(i)),
            _ => "{}".to_owned(),
        };
        let file = || proto::FileOperationRequest {
            path: text(0),
            options_json: object(1),
            confirmed,
        };
        let undefined = || crate::wire::encode(&Value::Undefined);
        let empty = || self.request(proto::Empty {});
        let result:JsonValue=match name{
            "info"=>return self.service.info(self.request(proto::InfoRequest{count_keys:matches!(arg(0),Value::Object(entries) if entries.iter().any(|(k,v)|k=="countKeys"&&matches!(v,Value::Bool(true)) ))})).await.map(|r|r.into_inner().json),
            "health"=>return self.service.health(empty()).await.map(|r|r.into_inner().json),
            "usage"=>return self.service.usage(self.request(proto::UsageRequest{options_json:object(0)})).await.map(|r|r.into_inner().json),
            "metricsText"=>json!(self.service.metrics_text(empty()).await?.into_inner().text),
            "checkIntegrity"=>return self.service.check_integrity(self.request(proto::CheckIntegrityRequest{repair:matches!(arg(0),Value::Object(entries) if entries.iter().any(|(k,v)|k=="repair"&&matches!(v,Value::Bool(true)) ))})).await.map(|r|r.into_inner().json),
            "compact"=>{self.service.compact(empty()).await?;return Ok(undefined());},
            "setReadOnly"=>{self.service.set_read_only(self.request(proto::SetReadOnlyRequest{read_only:boolean(0),reason:text(1)})).await?;return Ok(undefined());},
            "cacheStats"=>return self.service.cache_stats(empty()).await.map(|r|r.into_inner().json),
            "cacheInvalidate"=>json!(self.service.cache_invalidate(self.request(proto::CachePrefixRequest{key_prefix:text(0)})).await?.into_inner().count),
            "cacheWarm"=>json!(self.service.cache_warm(self.request(proto::CacheWarmRequest{key_prefix:text(0),limit:number(1)})).await?.into_inner().count),
            "backup"=>return self.service.backup_to_file(self.request(file())).await.map(|r|r.into_inner().json),
            "backupNow"=>return self.service.backup_now(empty()).await.map(|r|r.into_inner().json),
            "backupStatus"=>return self.service.backup_status(empty()).await.map(|r|r.into_inner().json),
            "manageBackups"=>return self.service.manage_backups(self.request(proto::ManageBackupsRequest{action:text(0),input_json:object(1),confirmed})).await.map(|r|r.into_inner().json),
            "restore"=>return self.service.restore_from_file(self.request(file())).await.map(|r|r.into_inner().json),
            "exportData"=>return self.service.export_data(self.request(file())).await.map(|r|r.into_inner().json),
            "importData"=>return self.service.import_data(self.request(file())).await.map(|r|r.into_inner().json),
            "shutdown"=>{self.service.shutdown(empty()).await?;json!(true)},
            _=>return Err(Status::invalid_argument(format!("Unknown maintenance operation: {name}"))),
        };
        Ok(result.to_string())
    }
}
