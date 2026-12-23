//! OpenTelemetry traces (step 13.6), sent with OTLP over HTTP.
//!
//! Off unless `OTEL_EXPORTER_OTLP_ENDPOINT` (or `..._TRACES_ENDPOINT`) is set;
//! the SDK reads the other standard `OTEL_*` variables. Spans never hold key
//! names, values, request paths or error messages, which can contain them.
use axum::{
    extract::MatchedPath,
    http::{HeaderMap, Method, Request, Response},
};
use opentelemetry::{
    Context, KeyValue,
    propagation::{Extractor, TextMapPropagator},
    trace::{FutureExt, SpanKind, Status, TraceContextExt, Tracer, TracerProvider},
};
use opentelemetry_sdk::{
    Resource,
    propagation::TraceContextPropagator,
    trace::{SdkTracer, SdkTracerProvider},
};
use ssdb_core::{core::CoreError, value::Value};
use std::{
    pin::Pin,
    sync::OnceLock,
    task::{Poll, ready},
};

static TRACER: OnceLock<SdkTracer> = OnceLock::new();

/// Sends the remaining spans when the engine stops.
pub struct Tracing(SdkTracerProvider);
impl Tracing {
    /// Flush and stop. Blocks for a few seconds at most.
    pub fn stop(self) {
        if let Err(error) = self.0.shutdown() {
            tracing::warn!(%error, "The last traces were not sent");
        }
    }
}

/// What the environment asks for: `Ok(false)` is off, `Err` is a setting this
/// engine cannot honour.
fn wanted(env: impl Fn(&str) -> Option<String>) -> Result<bool, String> {
    let get = |name: &str| {
        env(name)
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
    };
    if get("OTEL_SDK_DISABLED").is_some_and(|v| v.eq_ignore_ascii_case("true"))
        || get("OTEL_TRACES_EXPORTER").is_some_and(|v| v == "none")
        || (get("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT").is_none()
            && get("OTEL_EXPORTER_OTLP_ENDPOINT").is_none())
    {
        return Ok(false);
    }
    match get("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL").or_else(|| get("OTEL_EXPORTER_OTLP_PROTOCOL")) {
        Some(other) if other != "http/protobuf" => Err(format!(
            "OTEL_EXPORTER_OTLP_PROTOCOL={other} is not supported, only http/protobuf (port 4318)"
        )),
        _ => Ok(true),
    }
}

/// Start tracing when the environment asks for it. A bad setting is logged and
/// leaves tracing off: it must not keep the database from starting.
pub fn start() -> Option<Tracing> {
    let env = |name: &str| std::env::var(name).ok();
    let built = wanted(env).and_then(|on| {
        if !on {
            return Ok(None);
        }
        use opentelemetry_otlp::{Protocol, SpanExporter, WithExportConfig};
        SpanExporter::builder()
            .with_http()
            .with_protocol(Protocol::HttpBinary)
            .build()
            .map(Some)
            .map_err(|e| e.to_string())
    });
    let exporter = match built {
        Ok(exporter) => exporter?,
        Err(error) => {
            tracing::error!(%error, "Tracing is off");
            return None;
        }
    };
    let named = env("OTEL_SERVICE_NAME").is_some_and(|v| !v.is_empty())
        || env("OTEL_RESOURCE_ATTRIBUTES").is_some_and(|v| v.contains("service.name="));
    let mut resource =
        Resource::builder().with_attribute(KeyValue::new("service.version", crate::VERSION));
    if !named {
        resource = resource.with_service_name("ssdiskdb-engine");
    }
    let provider = SdkTracerProvider::builder()
        .with_batch_exporter(exporter)
        .with_resource(resource.build())
        .build();
    let _ = TRACER.set(provider.tracer("ssdiskdb-engine"));
    tracing::info!("Tracing is on (OpenTelemetry)");
    Some(Tracing(provider))
}

/// The span of one data operation, inside the span of its request.
pub(crate) async fn operation(
    name: &str,
    server_id: Option<&str>,
    work: impl Future<Output = Result<Value, CoreError>>,
) -> Result<Value, CoreError> {
    let Some(tracer) = TRACER.get() else {
        return work.await;
    };
    let mut attributes = vec![
        KeyValue::new("db.system.name", "ssdiskdb"),
        KeyValue::new("db.operation.name", name.to_owned()),
    ];
    if let Some(id) = server_id {
        attributes.push(KeyValue::new("ssdiskdb.server_id", id.to_owned()));
    }
    let span = tracer
        .span_builder(name.to_owned())
        .with_attributes(attributes)
        .start(tracer);
    let context = Context::current_with_span(span);
    let result = work.with_context(context.clone()).await;
    if let Err(error) = &result {
        fail(&context, error.name());
    }
    context.span().end();
    result
}

/// The span of one Redis command. The protocol carries no trace context, so
/// each command starts its own trace.
pub(crate) async fn command<T>(
    name: &str,
    work: impl Future<Output = T>,
    error: impl FnOnce(&T) -> Option<String>,
) -> T {
    let Some(tracer) = TRACER.get() else {
        return work.await;
    };
    let span = tracer
        .span_builder(name.to_owned())
        .with_kind(SpanKind::Server)
        .with_attributes([
            KeyValue::new("db.system.name", "ssdiskdb"),
            KeyValue::new("db.operation.name", name.to_owned()),
            KeyValue::new("network.protocol.name", "resp"),
        ])
        .start_with_context(tracer, &Context::new());
    let context = Context::new().with_span(span);
    let result = work.with_context(context.clone()).await;
    if let Some(kind) = error(&result) {
        fail(&context, &kind);
    }
    context.span().end();
    result
}

/// Whether tracing is on.
pub(crate) fn enabled() -> bool {
    TRACER.get().is_some()
}

fn fail(context: &Context, kind: &str) {
    let span = context.span();
    span.set_attribute(KeyValue::new("error.type", kind.to_owned()));
    span.set_status(Status::error(""));
}

struct Headers<'a>(&'a HeaderMap);
impl Extractor for Headers<'_> {
    fn get(&self, key: &str) -> Option<&str> {
        self.0.get(key).and_then(|v| v.to_str().ok())
    }
    fn keys(&self) -> Vec<&str> {
        self.0.keys().map(|k| k.as_str()).collect()
    }
}

/// Adds a server span to every request of an HTTP or gRPC listener, as a child
/// of the caller's `traceparent`. It ends with the response headers: the body
/// of a stream or subscription is not part of it.
#[derive(Clone, Copy)]
pub(crate) enum TraceLayer {
    Http,
    Grpc,
}
impl<S> tower_layer::Layer<S> for TraceLayer {
    type Service = TraceService<S>;
    fn layer(&self, inner: S) -> Self::Service {
        TraceService { inner, kind: *self }
    }
}
#[derive(Clone)]
pub(crate) struct TraceService<S> {
    inner: S,
    kind: TraceLayer,
}
impl<S, A, B> tower_service::Service<Request<A>> for TraceService<S>
where
    S: tower_service::Service<Request<A>, Response = Response<B>>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = Traced<S::Future>;
    fn poll_ready(&mut self, cx: &mut std::task::Context<'_>) -> Poll<Result<(), S::Error>> {
        self.inner.poll_ready(cx)
    }
    fn call(&mut self, request: Request<A>) -> Self::Future {
        let context = TRACER.get().and_then(|t| begin(t, self.kind, &request));
        // Entered here too: a service may do its work before returning the future.
        let _entered = context.clone().map(Context::attach);
        Traced {
            work: self.inner.call(request),
            kind: self.kind,
            context,
        }
    }
}
pin_project_lite::pin_project! {
    pub(crate) struct Traced<F> {
        #[pin]
        work: F,
        kind: TraceLayer,
        context: Option<Context>,
    }
}
impl<F: Future<Output = Result<Response<B>, E>>, B, E> Future for Traced<F> {
    type Output = F::Output;
    fn poll(self: Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> Poll<Self::Output> {
        let this = self.project();
        let result = {
            let _entered = this.context.clone().map(Context::attach);
            ready!(this.work.poll(cx))
        };
        if let Some(context) = this.context.take() {
            if let Ok(response) = &result {
                finish(&context, *this.kind, response);
            }
            context.span().end();
        }
        Poll::Ready(result)
    }
}

fn begin<A>(tracer: &SdkTracer, kind: TraceLayer, request: &Request<A>) -> Option<Context> {
    let (name, attributes) = match kind {
        TraceLayer::Http => {
            // The route's template, never the path: `/v1/kv/<key>` names a key.
            let route = request
                .extensions()
                .get::<MatchedPath>()
                .map(|r| r.as_str());
            if matches!(route, Some("/health" | "/metrics")) {
                return None;
            }
            let method = match *request.method() {
                Method::GET
                | Method::POST
                | Method::PUT
                | Method::DELETE
                | Method::HEAD
                | Method::OPTIONS
                | Method::PATCH => request.method().as_str().to_owned(),
                _ => "_OTHER".to_owned(),
            };
            let mut attributes = vec![KeyValue::new("http.request.method", method.clone())];
            let mut name = if method == "_OTHER" {
                "HTTP".to_owned()
            } else {
                method
            };
            if let Some(route) = route {
                name = format!("{name} {route}");
                attributes.push(KeyValue::new("http.route", route.to_owned()));
            }
            (name, attributes)
        }
        TraceLayer::Grpc => {
            let mut attributes = vec![KeyValue::new("rpc.system", "grpc")];
            let path = request.uri().path().trim_start_matches('/');
            let name = match path.split_once('/') {
                Some((service, method)) if service.starts_with("ssdiskdb.") => {
                    attributes.push(KeyValue::new("rpc.service", service.to_owned()));
                    attributes.push(KeyValue::new("rpc.method", method.to_owned()));
                    path.to_owned()
                }
                _ => "grpc".to_owned(),
            };
            (name, attributes)
        }
    };
    let parent = TraceContextPropagator::new()
        .extract_with_context(&Context::new(), &Headers(request.headers()));
    let span = tracer
        .span_builder(name)
        .with_kind(SpanKind::Server)
        .with_attributes(attributes)
        .start_with_context(tracer, &parent);
    Some(parent.with_span(span))
}

fn finish<B>(context: &Context, kind: TraceLayer, response: &Response<B>) {
    match kind {
        TraceLayer::Http => {
            let code = response.status().as_u16();
            context
                .span()
                .set_attribute(KeyValue::new("http.response.status_code", i64::from(code)));
            if code >= 500 {
                fail(context, &code.to_string());
            }
        }
        TraceLayer::Grpc => {
            // Tonic puts the status of a failed call in the headers.
            let code: i64 = Headers(response.headers())
                .get("grpc-status")
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            context
                .span()
                .set_attribute(KeyValue::new("rpc.grpc.status_code", code));
            // Only the codes that are the server's fault, as the semantic conventions say.
            if matches!(code, 2 | 4 | 12 | 13 | 14 | 15) {
                fail(context, &code.to_string());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentelemetry_sdk::trace::{InMemorySpanExporter, SpanData};
    use std::collections::HashMap;
    use tower_layer::Layer;
    use tower_service::Service;

    fn attribute(span: &SpanData, name: &str) -> Option<String> {
        span.attributes
            .iter()
            .find(|a| a.key.as_str() == name)
            .map(|a| a.value.to_string())
    }

    #[test]
    fn environment_switches_tracing_on() {
        let check = |vars: &[(&str, &str)]| {
            let vars: HashMap<_, _> = vars.iter().copied().collect();
            wanted(|name| vars.get(name).map(|v| v.to_string()))
        };
        let on = ("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318");
        assert_eq!(check(&[]), Ok(false));
        assert_eq!(check(&[("OTEL_EXPORTER_OTLP_ENDPOINT", " ")]), Ok(false));
        assert_eq!(check(&[on]), Ok(true));
        assert_eq!(
            check(&[("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "http://x")]),
            Ok(true)
        );
        assert_eq!(check(&[on, ("OTEL_SDK_DISABLED", "true")]), Ok(false));
        assert_eq!(check(&[on, ("OTEL_TRACES_EXPORTER", "none")]), Ok(false));
        assert_eq!(
            check(&[on, ("OTEL_EXPORTER_OTLP_PROTOCOL", "http/protobuf")]),
            Ok(true)
        );
        assert!(check(&[on, ("OTEL_EXPORTER_OTLP_PROTOCOL", "grpc")]).is_err());
    }

    // One test for everything that needs the process-wide tracer. Other tests of
    // this binary may add spans, so each check looks for its own.
    #[tokio::test]
    async fn spans_nest_and_hold_no_key_names() {
        let exporter = InMemorySpanExporter::default();
        let provider = SdkTracerProvider::builder()
            .with_simple_exporter(exporter.clone())
            .build();
        TRACER.set(provider.tracer("test")).unwrap();

        let trace = "4bf92f3577b34da6a3ce929d0e0e4736";
        let handler = || async {
            let failed = operation("trace-test-op", Some("app"), async {
                Err(CoreError::Type("secret-key holds a list".into()))
            })
            .await;
            assert!(failed.is_err());
            axum::http::StatusCode::INTERNAL_SERVER_ERROR
        };
        let mut app = axum::Router::<()>::new()
            .route("/trace-test/{*path}", axum::routing::get(handler))
            .route("/health", axum::routing::get(|| async {}))
            .layer(TraceLayer::Http);
        let get = |path: &str| {
            Request::get(path)
                .header("traceparent", format!("00-{trace}-00f067aa0ba902b7-01"))
                .body(axum::body::Body::empty())
                .unwrap()
        };
        app.call(get("/trace-test/secret-key")).await.unwrap();
        app.call(get("/health")).await.unwrap();

        let mut grpc = TraceLayer::Grpc.layer(tower_fn(|| {
            Response::builder()
                .header("grpc-status", "7")
                .body(())
                .unwrap()
        }));
        let call = Request::post("/ssdiskdb.admin.v1.TraceTest/Get")
            .body(())
            .unwrap();
        grpc.call(call).await.unwrap();

        command("TRACETEST", async { "WRONGTYPE secret-key" }, |r| {
            r.split(' ').next().map(str::to_owned)
        })
        .await;

        let spans = exporter.get_finished_spans().unwrap();
        let find = |name: &str| spans.iter().find(|s| s.name == name).expect(name);
        let request = find("GET /trace-test/{*path}");
        assert_eq!(request.span_context.trace_id().to_string(), trace);
        assert_eq!(request.parent_span_id.to_string(), "00f067aa0ba902b7");
        assert_eq!(
            attribute(request, "http.response.status_code").unwrap(),
            "500"
        );
        assert_eq!(request.status, Status::error(""));

        let op = find("trace-test-op");
        assert_eq!(op.parent_span_id, request.span_context.span_id());
        assert_eq!(attribute(op, "error.type").unwrap(), "TypeError");
        assert_eq!(attribute(op, "ssdiskdb.server_id").unwrap(), "app");

        let rpc = find("ssdiskdb.admin.v1.TraceTest/Get");
        assert_eq!(attribute(rpc, "rpc.grpc.status_code").unwrap(), "7");
        assert_eq!(rpc.status, Status::Unset, "a refusal is the caller's error");

        let redis = find("TRACETEST");
        assert_eq!(attribute(redis, "error.type").unwrap(), "WRONGTYPE");

        assert!(!spans.iter().any(|s| s.name.contains("/health")));
        assert!(!format!("{spans:?}").contains("secret-key"));
    }

    /// A service that answers with `make()`.
    fn tower_fn<F: Fn() -> Response<()>>(make: F) -> Answer<F> {
        Answer(make)
    }
    struct Answer<F>(F);
    impl<F: Fn() -> Response<()>> Service<Request<()>> for Answer<F> {
        type Response = Response<()>;
        type Error = std::convert::Infallible;
        type Future = std::future::Ready<Result<Response<()>, Self::Error>>;
        fn poll_ready(&mut self, _: &mut std::task::Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
        fn call(&mut self, _: Request<()>) -> Self::Future {
            std::future::ready(Ok((self.0)()))
        }
    }
}
