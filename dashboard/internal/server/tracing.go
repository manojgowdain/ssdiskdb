package server

import (
	"context"
	"net/http"

	"github.com/felixge/httpsnoop"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/version"
)

// StartTracing creates a bounded batch exporter when an OTLP endpoint is configured.
func StartTracing(ctx context.Context, getenv func(string) string) (*sdktrace.TracerProvider, error) {
	if getenv("OTEL_EXPORTER_OTLP_ENDPOINT") == "" && getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") == "" {
		return nil, nil
	}
	exporter, err := otlptracegrpc.New(ctx)
	if err != nil {
		return nil, err
	}
	provider := sdktrace.NewTracerProvider(sdktrace.WithBatcher(exporter), sdktrace.WithResource(resource.NewSchemaless(
		attribute.String("service.name", "ssdiskdb-dashboard"), attribute.String("service.version", version.Version))))
	otel.SetTracerProvider(provider)
	otel.SetTextMapPropagator(propagation.TraceContext{})
	return provider, nil
}

// TraceHandler records only the registered route and status. Request bodies,
// raw URLs, query strings and credentials never become span attributes.
func TraceHandler(handler http.Handler, provider *sdktrace.TracerProvider) http.Handler {
	if provider == nil {
		return handler
	}
	mux, _ := handler.(*http.ServeMux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		route := "unknown"
		if mux != nil {
			_, route = mux.Handler(r)
		}
		if route == "/api/" && permitted("admin", r.Method, r.URL.Path) {
			route = r.URL.Path
		}
		ctx := otel.GetTextMapPropagator().Extract(r.Context(), propagation.HeaderCarrier(r.Header))
		ctx, span := provider.Tracer("ssdiskdb-dashboard").Start(ctx, "http.request", trace.WithSpanKind(trace.SpanKindServer), trace.WithAttributes(attribute.String("http.route", route)))
		defer span.End()
		metrics := httpsnoop.CaptureMetrics(handler, w, r.WithContext(ctx))
		span.SetAttributes(attribute.Int("http.response.status_code", metrics.Code))
		if metrics.Code >= 500 {
			span.SetStatus(codes.Error, "")
		}
	})
}
