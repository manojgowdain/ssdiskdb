package tracing

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

func TestWanted(t *testing.T) {
	const endpoint = "OTEL_EXPORTER_OTLP_ENDPOINT"
	for _, c := range []struct {
		env  map[string]string
		on   bool
		fail bool
	}{
		{nil, false, false},
		{map[string]string{endpoint: "http://localhost:4318"}, true, false},
		{map[string]string{"OTEL_EXPORTER_OTLP_TRACES_ENDPOINT": "http://x/v1/traces"}, true, false},
		{map[string]string{endpoint: "http://x", "OTEL_SDK_DISABLED": "true"}, false, false},
		{map[string]string{endpoint: "http://x", "OTEL_TRACES_EXPORTER": "none"}, false, false},
		{map[string]string{endpoint: "http://x", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf"}, true, false},
		{map[string]string{endpoint: "http://x", "OTEL_EXPORTER_OTLP_PROTOCOL": "grpc"}, false, true},
	} {
		on, err := wanted(func(name string) string { return c.env[name] })
		if on != c.on || (err != nil) != c.fail {
			t.Errorf("%v: %v, %v", c.env, on, err)
		}
	}
}

func TestSpansPassTheTraceOnWithoutQueryValues(t *testing.T) {
	spans := tracetest.NewInMemoryExporter()
	tr := newTracing(t.Context(), sdktrace.WithSyncer(spans))

	var passed string
	remote := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { passed = r.Header.Get("traceparent") }))
	defer remote.Close()
	client := &http.Client{Transport: tr.Transport(http.DefaultTransport)}
	h := tr.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, ok := w.(http.Flusher); !ok {
			t.Error("the traced writer cannot flush: live events would stall")
		}
		if r.URL.Path == "/api/keys" && r.URL.Query().Get("search") != "secret-key" {
			t.Errorf("the handler lost the query: %q", r.URL)
		}
		req, _ := http.NewRequestWithContext(r.Context(), "POST", remote.URL+"/api/rpc", nil)
		res, err := client.Do(req)
		if err != nil {
			t.Error(err)
			return
		}
		_ = res.Body.Close()
	}))
	for _, path := range []string{"/api/keys?search=secret-key", "/healthz", "/"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
		if path != "/api/keys?search=secret-key" {
			continue
		}
		got := spans.GetSpans()
		if len(got) != 2 || got[1].Name != "GET /api/keys" || got[0].Parent.SpanID() != got[1].SpanContext.SpanID() {
			t.Fatalf("spans: %+v", got)
		}
		if !strings.Contains(passed, got[0].SpanContext.TraceID().String()) {
			t.Errorf("traceparent %q", passed)
		}
		if text := fmt.Sprintf("%+v", got); strings.Contains(text, "secret-key") {
			t.Errorf("a key name is in the spans: %s", text)
		}
		spans.Reset()
	}
	for _, s := range spans.GetSpans() {
		if s.Name != "POST" { // the handler's own client call
			t.Errorf("unexpected span %q", s.Name)
		}
	}
}

func TestOffDoesNothing(t *testing.T) {
	var off *Tracing
	h := http.NewServeMux()
	if off.Handler(h) != http.Handler(h) || off.Transport(http.DefaultTransport) != http.DefaultTransport || off.DialOptions() != nil {
		t.Error("tracing that is off must not wrap anything")
	}
	off.Stop(nil)
}
