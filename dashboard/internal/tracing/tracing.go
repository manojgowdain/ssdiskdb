// Package tracing sends OpenTelemetry traces of the dashboard's requests with
// OTLP over HTTP (step 13.6). It is off unless OTEL_EXPORTER_OTLP_ENDPOINT (or
// OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) is set; the SDK reads the other standard
// OTEL_* variables. The engine continues the trace of each call it gets.
package tracing

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/version"
	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"google.golang.org/grpc"
)

// Tracing adds spans to the dashboard's HTTP server and engine client. A nil
// *Tracing is valid and does nothing: tracing is off.
type Tracing struct {
	provider *sdktrace.TracerProvider
}

// wanted reports whether the environment asks for traces, or why it cannot be honoured.
func wanted(getenv func(string) string) (bool, error) {
	get := func(name string) string { return strings.TrimSpace(getenv(name)) }
	if strings.EqualFold(get("OTEL_SDK_DISABLED"), "true") || get("OTEL_TRACES_EXPORTER") == "none" ||
		(get("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") == "" && get("OTEL_EXPORTER_OTLP_ENDPOINT") == "") {
		return false, nil
	}
	protocol := get("OTEL_EXPORTER_OTLP_TRACES_PROTOCOL")
	if protocol == "" {
		protocol = get("OTEL_EXPORTER_OTLP_PROTOCOL")
	}
	if protocol != "" && protocol != "http/protobuf" {
		return false, fmt.Errorf("OTEL_EXPORTER_OTLP_PROTOCOL=%s is not supported, only http/protobuf (port 4318)", protocol)
	}
	return true, nil
}

// Start returns nil when tracing is off. A bad setting is logged and leaves it
// off: it must not keep the dashboard from starting.
func Start(ctx context.Context, getenv func(string) string, log *slog.Logger) *Tracing {
	on, err := wanted(getenv)
	if err == nil && !on {
		return nil
	}
	var exporter sdktrace.SpanExporter
	if err == nil {
		exporter, err = otlptracehttp.New(ctx)
	}
	if err != nil {
		log.Error("tracing is off", "error", err)
		return nil
	}
	otel.SetErrorHandler(otel.ErrorHandlerFunc(func(err error) { log.Warn("tracing", "error", err) }))
	log.Info("tracing is on (OpenTelemetry)")
	return newTracing(ctx, sdktrace.WithBatcher(exporter))
}

func newTracing(ctx context.Context, export sdktrace.TracerProviderOption) *Tracing {
	// WithFromEnv comes last, so OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES win.
	// An error here is about one malformed attribute; the resource is still usable.
	res, _ := resource.New(ctx,
		resource.WithTelemetrySDK(),
		resource.WithAttributes(attribute.String("service.name", "ssdiskdb-dashboard"), attribute.String("service.version", version.Version)),
		resource.WithFromEnv())
	return &Tracing{sdktrace.NewTracerProvider(export, sdktrace.WithResource(res))}
}

// Stop sends the remaining spans.
func (t *Tracing) Stop(log *slog.Logger) {
	if t == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := t.provider.Shutdown(ctx); err != nil {
		log.Warn("the last traces were not sent", "error", err)
	}
}

// Handler adds a span to every /api request. Pages, assets and /healthz get none.
func (t *Tracing) Handler(next http.Handler) http.Handler {
	if t == nil {
		return next
	}
	// otelhttp records the query, which can name a key: hide it from the span
	// and give it back to the dashboard's own handler.
	inner := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if query, _ := r.Context().Value(queryKey{}).(string); query != "" {
			r = withQuery(r, query)
		}
		next.ServeHTTP(w, r)
	})
	traced := otelhttp.NewHandler(inner, "dashboard",
		otelhttp.WithTracerProvider(t.provider), otelhttp.WithPropagators(propagation.TraceContext{}),
		otelhttp.WithFilter(func(r *http.Request) bool { return strings.HasPrefix(r.URL.Path, "/api/") }),
		otelhttp.WithSpanNameFormatter(func(_ string, r *http.Request) string { return r.Method + " " + r.URL.Path }))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if query := r.URL.RawQuery; query != "" {
			r = withQuery(r.WithContext(context.WithValue(r.Context(), queryKey{}, query)), "")
		}
		traced.ServeHTTP(w, r)
	})
}

type queryKey struct{}

// withQuery is a shallow copy of r with another query string.
func withQuery(r *http.Request, query string) *http.Request {
	u := *r.URL
	u.RawQuery = query
	r = r.WithContext(r.Context())
	r.URL = &u
	return r
}

// Transport adds a span to every request to a remote server and passes the trace on.
func (t *Tracing) Transport(next http.RoundTripper) http.RoundTripper {
	if t == nil {
		return next
	}
	return otelhttp.NewTransport(next, otelhttp.WithTracerProvider(t.provider), otelhttp.WithPropagators(propagation.TraceContext{}))
}

// DialOptions adds a span to every engine admin call and passes the trace on.
func (t *Tracing) DialOptions() []grpc.DialOption {
	if t == nil {
		return nil
	}
	return []grpc.DialOption{grpc.WithStatsHandler(otelgrpc.NewClientHandler(
		otelgrpc.WithTracerProvider(t.provider), otelgrpc.WithPropagators(propagation.TraceContext{})))}
}
