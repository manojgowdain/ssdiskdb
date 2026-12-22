package engine

import (
	"context"
	"encoding/json"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"net"
	"os"
	"path/filepath"
	"testing"
)

type fake struct {
	pb.UnimplementedSSDiskDBAdminServer
}

func (fake) Stats(ctx context.Context, _ *pb.Empty) (*pb.JsonReport, error) {
	md, _ := metadata.FromIncomingContext(ctx)
	if md.Get("authorization")[0] != "Bearer test-token" || md.Get("x-ssdiskdb-actor")[0] != "operator" {
		return nil, status.Error(codes.Unauthenticated, "headers")
	}
	return &pb.JsonReport{Json: "{}"}, nil
}
func TestAdminStats(t *testing.T) {
	addr, file := os.Getenv("SSDB_TEST_ADMIN_ADDR"), os.Getenv("SSDB_TEST_ADMIN_TOKEN_FILE")
	if addr == "" {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		server := grpc.NewServer()
		pb.RegisterSSDiskDBAdminServer(server, fake{})
		go func() { _ = server.Serve(ln) }()
		defer server.Stop()
		addr = ln.Addr().String()
		file = filepath.Join(t.TempDir(), "token")
		if err := os.WriteFile(file, []byte("test-token"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	c, err := Open(addr, file)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	stats, err := c.Stats(WithActor(context.Background(), "operator"), &pb.Empty{})
	if err != nil || !json.Valid([]byte(stats.GetJson())) {
		t.Fatalf("stats: %v", err)
	}
}
