package server

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	collector "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	tracepb "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/grpc"
)

type traceCollector struct {
	collector.UnimplementedTraceServiceServer
	mu       sync.Mutex
	requests []*collector.ExportTraceServiceRequest
}

func (c *traceCollector) Export(_ context.Context, req *collector.ExportTraceServiceRequest) (*collector.ExportTraceServiceResponse, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.requests = append(c.requests, req)
	return &collector.ExportTraceServiceResponse{}, nil
}

func TestOTLPTracing(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	receiver := &traceCollector{}
	grpcServer := grpc.NewServer()
	collector.RegisterTraceServiceServer(grpcServer, receiver)
	go func() { _ = grpcServer.Serve(listener) }()
	defer grpcServer.Stop()
	t.Setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://"+listener.Addr().String())
	t.Setenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT", "http://"+listener.Addr().String())
	t.Setenv("OTEL_EXPORTER_OTLP_INSECURE", "true")
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	provider, err := StartTracing(ctx, os.Getenv)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = provider.Shutdown(ctx) }()

	// Optionally exercise the Rust binary and real dashboard admin transport as well.
	var client *engine.Client
	if binary := os.Getenv("SSDB_TRACE_ENGINE"); binary != "" {
		dir := t.TempDir()
		freePort := func() string {
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = l.Close() }()
			return strings.Split(l.Addr().String(), ":")[1]
		}
		adminPort, httpPort, respPort := freePort(), freePort(), freePort()
		cmd := exec.CommandContext(ctx, binary, "--path", dir, "--host", "127.0.0.1", "--port", httpPort, "--grpc-port", "0", "--admin-port", adminPort, "--resp-port", respPort)
		cmd.Stdout, cmd.Stderr = io.Discard, io.Discard
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		defer func() { _ = cmd.Process.Kill() }()
		client, err = engine.Open("127.0.0.1:"+adminPort, filepath.Join(dir, "admin.token"))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = client.Close() }()
		for {
			if _, err = client.Health(ctx, &pb.Empty{}); err == nil {
				break
			}
			select {
			case <-ctx.Done():
				t.Fatal("engine did not become ready", err)
			case err := <-done:
				t.Fatal("engine exited", err)
			case <-time.After(100 * time.Millisecond):
			}
		}
		if _, err := client.CallUnscoped(ctx, &pb.CallUnscopedRequest{Method: "trace-secret", ArgsJson: "[]", Confirmed: true}); err == nil {
			t.Fatal("unknown operation unexpectedly succeeded")
		}
		request, _ := http.NewRequestWithContext(ctx, "GET", "http://127.0.0.1:"+httpPort+"/health?key=trace-secret", nil)
		res, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		_ = res.Body.Close()
		conn, err := net.DialTimeout("tcp", "127.0.0.1:"+respPort, time.Second)
		if err != nil {
			t.Fatal(err)
		}
		_ = conn.SetDeadline(time.Now().Add(time.Second))
		_, err = conn.Write([]byte("*1\r\n$4\r\nPING\r\n"))
		if err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 64)
		_, err = conn.Read(buf)
		_ = conn.Close()
		if err != nil {
			t.Fatal(err)
		}
		defer func() {
			if _, err := client.Shutdown(ctx, &pb.Empty{}); err != nil {
				t.Error(err)
				return
			}
			select {
			case err := <-done:
				if err != nil {
					t.Error(err)
				}
			case <-ctx.Done():
				t.Error("engine did not stop")
			}
		}()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/stats", func(w http.ResponseWriter, r *http.Request) {
		if client != nil {
			if _, err := client.Stats(r.Context(), &pb.Empty{}); err != nil {
				t.Error(err)
				w.WriteHeader(502)
				return
			}
		}
		w.WriteHeader(http.StatusNoContent)
	})
	r := httptest.NewRequest("GET", "/api/stats?secret=trace-secret", nil)
	r.Header.Set("Authorization", "Bearer trace-secret")
	r.Header.Set("traceparent", "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01")
	w := httptest.NewRecorder()
	TraceHandler(mux, provider).ServeHTTP(w, r)
	if w.Code != http.StatusNoContent {
		t.Fatal(w.Code)
	}
	if err := provider.ForceFlush(ctx); err != nil {
		t.Fatal(err)
	}
	var dashboard, grpcClient, engineServer, engineHTTP, engineRESP *tracepb.Span
	for {
		receiver.mu.Lock()
		for _, req := range receiver.requests {
			if strings.Contains(req.String(), "trace-secret") {
				t.Error("secret appeared in trace export")
			}
			for _, rs := range req.ResourceSpans {
				var service string
				for _, attr := range rs.GetResource().GetAttributes() {
					if attr.Key == "service.name" {
						service = attr.Value.GetStringValue()
					}
				}
				for _, ss := range rs.ScopeSpans {
					for _, span := range ss.Spans {
						switch {
						case span.Name == "http.request" && service == "ssdiskdb-dashboard":
							dashboard = span
						case span.Name == "ssdiskdb.admin.v1.SSDiskDBAdmin/Stats":
							grpcClient = span
						case span.Name == "grpc.request" && grpcClient != nil && bytes.Equal(span.ParentSpanId, grpcClient.SpanId):
							engineServer = span
						case span.Name == "http.request" && service == "ssdiskdb-engine":
							engineHTTP = span
						case span.Name == "resp.command":
							engineRESP = span
						}
					}
				}
			}
		}
		receiver.mu.Unlock()
		if dashboard != nil && (client == nil || grpcClient != nil && engineServer != nil && engineHTTP != nil && engineRESP != nil) {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal("expected spans were not exported", dashboard != nil, grpcClient != nil, engineServer != nil, engineHTTP != nil, engineRESP != nil)
		case <-time.After(100 * time.Millisecond):
		}
	}
	if len(dashboard.TraceId) != 16 || !bytes.Equal(dashboard.ParentSpanId, []byte{1, 35, 69, 103, 137, 171, 205, 239}) {
		t.Fatal("incoming trace context not preserved")
	}
	if client != nil && (!bytes.Equal(grpcClient.ParentSpanId, dashboard.SpanId) || !bytes.Equal(engineServer.TraceId, dashboard.TraceId)) {
		t.Fatal("dashboard and engine trace not connected")
	}
}
