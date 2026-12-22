package engine

import (
	"bytes"
	"context"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

func TestResolveDefaults(t *testing.T) {
	t.Setenv("SSDISKDB_ENGINE_ADMIN_ADDR", "")
	t.Setenv("SSDISKDB_ADMIN_PORT", "9123")
	t.Setenv("SSDISKDB_ENGINE_ADMIN_TOKEN_FILE", "")
	dir := t.TempDir()
	got, err := Resolve(Target{DataDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if got.Admin != "127.0.0.1:9123" || got.TokenFile != filepath.Join(dir, "admin.token") {
		t.Fatalf("got %+v", got)
	}
}

func TestResolveFindsServiceToken(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, "data"), 0o700); err != nil {
		t.Fatal(err)
	}
	token := filepath.Join(home, "data", "admin.token")
	if err := os.WriteFile(token, []byte("t\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SSDISKDB_ENGINE_ADMIN_TOKEN_FILE", "")
	t.Setenv("SSDISKDB_DATA_DIR", "")
	t.Setenv("SSDISKDB_SERVICE_HOME", home)
	got, err := Resolve(Target{})
	if err != nil || got.TokenFile != token {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestOpenRefusesRemoteAdmin(t *testing.T) {
	token := filepath.Join(t.TempDir(), "admin.token")
	if err := os.WriteFile(token, []byte("t"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Open(Target{Admin: "10.0.0.5:8973", TokenFile: token})
	if err == nil || !strings.Contains(err.Error(), "loopback") {
		t.Fatalf("err = %v", err)
	}
}

// The CLI carries a copy of the dashboard's generated admin client; they must not drift.
func TestGeneratedClientMatchesDashboard(t *testing.T) {
	for _, name := range []string{"admin.pb.go", "admin_grpc.pb.go"} {
		mine, err := os.ReadFile(filepath.Join("pb", name))
		if err != nil {
			t.Fatal(err)
		}
		theirs, err := os.ReadFile(filepath.Join("..", "..", "..", "dashboard", "internal", "engine", "pb", name))
		if err != nil {
			t.Skipf("dashboard copy not found: %v", err)
		}
		norm := func(b []byte) []byte { return bytes.ReplaceAll(b, []byte("\r\n"), []byte("\n")) }
		if !bytes.Equal(norm(mine), norm(theirs)) {
			t.Errorf("cli/internal/engine/pb/%s differs from dashboard/internal/engine/pb/%s: copy it again", name, name)
		}
	}
}

// tokenCheck answers one unary and one streaming call, each only with the token.
type tokenCheck struct {
	pb.UnimplementedSSDiskDBAdminServer
}

func authorized(ctx context.Context) error {
	md, _ := metadata.FromIncomingContext(ctx)
	if got := md.Get("authorization"); len(got) != 1 || got[0] != "Bearer secret-token" {
		return status.Error(codes.Unauthenticated, "Authentication required")
	}
	return nil
}
func (tokenCheck) Health(ctx context.Context, _ *pb.Empty) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"status":"ok"}`}, authorized(ctx)
}
func (tokenCheck) StreamFileOut(_ *pb.StreamFileRequest, stream grpc.ServerStreamingServer[pb.StreamFileChunk]) error {
	if err := authorized(stream.Context()); err != nil {
		return err
	}
	return stream.Send(&pb.StreamFileChunk{ReportJson: "{}"})
}

// Unary and streaming calls both carry the admin token (streams once did not).
func TestOpenSendsTheTokenOnStreams(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	pb.RegisterSSDiskDBAdminServer(server, tokenCheck{})
	go func() { _ = server.Serve(listener) }()
	defer server.Stop()
	token := filepath.Join(t.TempDir(), "admin.token")
	if err := os.WriteFile(token, []byte("secret-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Open(Target{Admin: listener.Addr().String(), TokenFile: token})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	ctx := context.Background()
	if _, err := c.Health(ctx, &pb.Empty{}); err != nil {
		t.Fatalf("unary: %v", err)
	}
	stream, err := c.StreamFileOut(ctx, &pb.StreamFileRequest{Operation: "export"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := stream.Recv(); err != nil {
		t.Fatalf("stream: %v", err)
	}
}
