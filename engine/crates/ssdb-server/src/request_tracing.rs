//! Opt-in OpenTelemetry request tracing.
use axum::{
    extract::{MatchedPath, Request},
    http::HeaderMap,
    middleware::Next,
    response::Response,
};
use opentelemetry::{
    KeyValue,
    propagation::{Extractor, TextMapPropagator},
    trace::TracerProvider as _,
};
use opentelemetry_otlp::WithTonicConfig;
use opentelemetry_sdk::{Resource, propagation::TraceContextPropagator, trace::TracerProvider};
use tracing::{Instrument, Span};
use tracing_opentelemetry::OpenTelemetrySpanExt;
use tracing_subscriber::{Layer, layer::SubscriberExt, util::SubscriberInitExt};

const TARGET: &str = "ssdb_request";

/// Initialize logging and optional OTLP request tracing.
pub fn init() -> Result<Option<TracerProvider>, Box<dyn std::error::Error>> {
    let fmt = tracing_subscriber::fmt::layer()
        .with_target(false)
        .with_ansi(colors())
        .with_filter(tracing_subscriber::filter::filter_fn(|meta| {
            meta.target() != TARGET && *meta.level() <= tracing::Level::INFO
        }));
    let endpoint = std::env::var("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
        .ok()
        .filter(|v| !v.is_empty())
        .or_else(|| {
            std::env::var("OTEL_EXPORTER_OTLP_ENDPOINT")
                .ok()
                .filter(|v| !v.is_empty())
        });
    let Some(endpoint) = endpoint else {
        tracing_subscriber::registry().with(fmt).try_init()?;
        return Ok(None);
    };
    let _ = crate::ring_provider().install_default();
    let mut exporter = opentelemetry_otlp::SpanExporter::builder().with_tonic();
    if endpoint.starts_with("https://") {
        exporter =
            exporter.with_tls_config(tonic::transport::ClientTlsConfig::new().with_native_roots());
    }
    let exporter = exporter.build()?;
    let provider = TracerProvider::builder()
        .with_resource(Resource::new_with_defaults([
            KeyValue::new("service.name", "ssdiskdb-engine"),
            KeyValue::new("service.version", crate::VERSION),
        ]))
        .with_batch_exporter(exporter, opentelemetry_sdk::runtime::Tokio)
        .build();
    let layer = tracing_opentelemetry::layer()
        .with_tracer(provider.tracer("ssdiskdb-engine"))
        .with_filter(tracing_subscriber::filter::filter_fn(|meta| {
            meta.target() == TARGET
        }));
    tracing_subscriber::registry()
        .with(fmt)
        .with(layer)
        .try_init()?;
    Ok(Some(provider))
}

/// Colors are for people: only on a terminal, and not when `NO_COLOR` is set.
fn colors() -> bool {
    use std::io::IsTerminal;
    std::env::var_os("NO_COLOR").is_none_or(|v| v.is_empty()) && std::io::stdout().is_terminal()
}

struct Headers<'a>(&'a HeaderMap);
impl Extractor for Headers<'_> {
    fn get(&self, key: &str) -> Option<&str> {
        self.0.get(key)?.to_str().ok()
    }
    fn keys(&self) -> Vec<&str> {
        self.0.keys().map(|k| k.as_str()).collect()
    }
}
fn parent(span: &Span, headers: &HeaderMap) {
    if !span.is_disabled() {
        span.set_parent(TraceContextPropagator::new().extract(&Headers(headers)));
    }
}

pub(crate) async fn http(request: Request, next: Next) -> Response {
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map_or("unknown", MatchedPath::as_str);
    let span = tracing::info_span!(target: TARGET, "http.request", otel.kind = "server", http.route = route, http.response.status_code = tracing::field::Empty, otel.status_code = tracing::field::Empty);
    parent(&span, request.headers());
    let response = next.run(request).instrument(span.clone()).await;
    span.record("http.response.status_code", response.status().as_u16());
    if response.status().is_server_error() {
        span.record("otel.status_code", "ERROR");
    }
    response
}

pub(crate) fn grpc(request: &axum::http::Request<()>) -> Span {
    let service = match request.uri().path().split('/').nth(1) {
        Some("ssdiskdb.v1.SSDiskDB") => "ssdiskdb.v1.SSDiskDB",
        Some("ssdiskdb.admin.v1.SSDiskDBAdmin") => "ssdiskdb.admin.v1.SSDiskDBAdmin",
        _ => "unknown",
    };
    let method = request.uri().path().rsplit('/').next().unwrap_or_default();
    // Only known RPC names are recorded. Unknown paths can contain arbitrary data.
    let method = match method {
        "Handshake"
        | "Get"
        | "Set"
        | "Delete"
        | "Exists"
        | "Incr"
        | "Expire"
        | "TTL"
        | "Persist"
        | "MGet"
        | "MSet"
        | "MDelete"
        | "Batch"
        | "HashGet"
        | "HashSet"
        | "HashDelete"
        | "ZGet"
        | "ZSet"
        | "ZDelete"
        | "Scan"
        | "GetAllKeysPage"
        | "StreamScan"
        | "GetAllKeys"
        | "Stats"
        | "Flush"
        | "Call"
        | "Publish"
        | "Subscribe"
        | "Request"
        | "Info"
        | "Health"
        | "Usage"
        | "MetricsText"
        | "CheckIntegrity"
        | "Compact"
        | "SetReadOnly"
        | "CacheStats"
        | "CacheInvalidate"
        | "CacheWarm"
        | "KeysPage"
        | "CallUnscoped"
        | "Catalog"
        | "ManageBackups"
        | "BackupNow"
        | "BackupStatus"
        | "DownloadBackup"
        | "UploadBackup"
        | "BackupToFile"
        | "RestoreFromFile"
        | "VerifyBackupFile"
        | "ExportData"
        | "ImportData"
        | "StreamFileOut"
        | "StreamFileIn"
        | "ListServers"
        | "UpsertServer"
        | "RemoveServer"
        | "ToggleServerBlocked"
        | "ReissueServerKey"
        | "ClientActivity"
        | "RateLimitActivity"
        | "SubscribeEvents"
        | "PubSubChannels"
        | "GetListeners"
        | "SetTlsCertificate"
        | "ClearTlsCertificate"
        | "Shutdown" => method,
        _ => "unknown",
    };
    let span = tracing::info_span!(target: TARGET, "grpc.request", otel.kind = "server", rpc.system = "grpc", rpc.service = service, rpc.method = method);
    parent(&span, request.headers());
    span
}

pub(crate) fn resp() -> Span {
    tracing::info_span!(target: TARGET, "resp.command", otel.kind = "server", db.system = "redis", otel.status_code = tracing::field::Empty)
}
