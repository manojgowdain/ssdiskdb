package ssdiskdb

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"

	"github.com/manojgowdain/ssdiskdb-go/internal/pb"
)

// grpcStub is a gRPC server that answers Call with a function.
type grpcStub struct {
	pb.UnimplementedSSDiskDBServer
	answer func(context.Context) (string, error)

	mu       sync.Mutex
	requests []string
	peers    map[string]bool
	metadata metadata.MD
}

func (s *grpcStub) Handshake(_ context.Context, r *pb.HandshakeRequest) (*pb.HandshakeResponse, error) {
	return &pb.HandshakeResponse{Accepted: true, ServerId: r.GetServerId(), ServerVersion: "1.2.3"}, nil
}

func (s *grpcStub) Call(ctx context.Context, r *pb.CallRequest) (*pb.CallResponse, error) {
	from, _ := peer.FromContext(ctx)
	s.mu.Lock()
	s.requests = append(s.requests, r.GetMethod()+" "+r.GetArgsJson())
	s.peers[from.Addr.String()] = true
	s.metadata, _ = metadata.FromIncomingContext(ctx)
	s.mu.Unlock()
	result, err := s.answer(ctx)
	return &pb.CallResponse{ResultJson: result}, err
}

func (s *grpcStub) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.requests)
}

// serve starts the stub on an address and returns the server and the address.
func (s *grpcStub) serve(t *testing.T, address string) (*grpc.Server, string) {
	t.Helper()
	listener, err := net.Listen("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	pb.RegisterSSDiskDBServer(server, s)
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(server.Stop)
	return server, listener.Addr().String()
}

func newGRPCStub(t *testing.T, answer func(context.Context) (string, error), opts ...Option) (*grpcStub, *grpc.Server, *Client, string) {
	t.Helper()
	stub := &grpcStub{answer: answer, peers: map[string]bool{}}
	server, address := stub.serve(t, "127.0.0.1:0")
	client, err := New("ssdiskdb://key@"+address+"/app", opts...)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return stub, server, client, address
}

func always(result string) func(context.Context) (string, error) {
	return func(context.Context) (string, error) { return result, nil }
}

func TestGRPCRequestFormat(t *testing.T) {
	ctx := context.Background()
	stub, _, db, _ := newGRPCStub(t, always(`1`))
	if err := db.Handshake(ctx); err != nil || db.ServerVersion() != "1.2.3" {
		t.Errorf("handshake: %v, version %q", err, db.ServerVersion())
	}
	if stored, err := db.Set(ctx, "é", []byte("v"), TTL(time.Second)); err != nil || !stored {
		t.Fatalf("got %v, %v", stored, err)
	}
	if want := `set ["é",{"$ssdb":"buffer","base64":"dg=="},{"ttl":1000}]`; stub.requests[0] != want {
		t.Errorf("sent %s, want %s", stub.requests[0], want)
	}
	if key, id := stub.metadata.Get("authorization"), stub.metadata.Get("x-ssdiskdb-server-id"); key[0] != "Bearer key" || id[0] != "app" {
		t.Errorf("identity: %v %v", key, id)
	}
}

func TestGRPCSharesOneConnection(t *testing.T) {
	stub, _, db, _ := newGRPCStub(t, func(context.Context) (string, error) {
		time.Sleep(5 * time.Millisecond)
		return `1`, nil
	})
	var group sync.WaitGroup
	for range 32 {
		group.Add(1)
		go func() {
			defer group.Done()
			for range 10 {
				if _, err := db.Incr(context.Background(), "k"); err != nil {
					t.Error(err)
				}
			}
		}()
	}
	group.Wait()
	if stub.count() != 320 || len(stub.peers) != 1 {
		t.Errorf("%d requests over %d connections, want 320 over 1", stub.count(), len(stub.peers))
	}
}

func TestGRPCReconnects(t *testing.T) {
	ctx := context.Background()
	stub, server, db, address := newGRPCStub(t, always(`1`))
	if _, err := db.Incr(ctx, "k"); err != nil {
		t.Fatal(err)
	}
	server.Stop()
	var connection *ConnectionError
	// The outcome is unknown if the call went out before the client noticed.
	if _, err := db.Incr(ctx, "k"); !errors.As(err, &connection) {
		t.Errorf("a stopped server: %v", err)
	}
	stub.serve(t, address)
	deadline := time.Now().Add(15 * time.Second)
	for {
		_, err := db.Incr(ctx, "k")
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}
	if stub.count() != 2 {
		t.Errorf("%d requests, want 2", stub.count())
	}
}

func TestGRPCInterruptedCalls(t *testing.T) {
	ctx := context.Background()
	// The server dies while it runs the write.
	var server *grpc.Server
	stub, server, db, _ := newGRPCStub(t, func(ctx context.Context) (string, error) {
		go server.Stop()
		<-ctx.Done()
		return "", ctx.Err()
	})
	var connection *ConnectionError
	if _, err := db.Incr(ctx, "k"); !errors.As(err, &connection) || !connection.OutcomeUnknown {
		t.Errorf("an interrupted write: %v", err)
	}
	if stub.count() != 1 {
		t.Errorf("the write was sent %d times", stub.count())
	}

	stub, _, db, _ = newGRPCStub(t, func(context.Context) (string, error) {
		return "", status.Error(codes.Unavailable, "connection reset")
	})
	if _, err := db.Get(ctx, "k"); !errors.As(err, &connection) || connection.OutcomeUnknown {
		t.Errorf("an interrupted read: %v", err)
	}
	if stub.count() != 2 {
		t.Errorf("the read was sent %d times, want 2", stub.count())
	}
}

func TestGRPCStatusCodes(t *testing.T) {
	tests := map[codes.Code]int{
		codes.Unauthenticated: 0, codes.PermissionDenied: 0, codes.InvalidArgument: 400,
		codes.ResourceExhausted: 413, codes.Internal: 500, codes.FailedPrecondition: 500,
	}
	for code, want := range tests {
		_, _, db, _ := newGRPCStub(t, func(context.Context) (string, error) { return "", status.Error(code, "refused for key") })
		_, err := db.Get(context.Background(), "k")
		if err == nil || !strings.Contains(err.Error(), "refused for <redacted>") {
			t.Errorf("%v: %v", code, err)
		}
		var operation *OperationError
		if want == 0 {
			if !errors.Is(err, ErrAuthentication) {
				t.Errorf("%v: %v", code, err)
			}
		} else if !errors.As(err, &operation) || operation.Status != want || operation.Action != "get" {
			t.Errorf("%v: %v, want status %d", code, err, want)
		}
	}
}

func TestGRPCTimeoutAndCancel(t *testing.T) {
	hang := func(ctx context.Context) (string, error) { <-ctx.Done(); return "", ctx.Err() }
	_, _, db, _ := newGRPCStub(t, hang, WithTimeout(100*time.Millisecond))
	var connection *ConnectionError
	_, err := db.Set(context.Background(), "k", 1)
	if !errors.Is(err, context.DeadlineExceeded) || !errors.As(err, &connection) || !connection.OutcomeUnknown {
		t.Errorf("timeout: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = db.Get(ctx, "k"); !errors.Is(err, context.Canceled) {
		t.Errorf("cancel: %v", err)
	}
}

func TestGRPCNoServer(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := listener.Addr().String()
	_ = listener.Close()
	db, err := New("ssdiskdb://key@" + address + "/app")
	if err != nil {
		t.Fatal(err)
	}
	var connection *ConnectionError
	if _, err := db.Set(context.Background(), "k", 1); !errors.As(err, &connection) || connection.OutcomeUnknown {
		t.Errorf("no server: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Error(err)
	}
	if err := db.Close(); err != nil {
		t.Errorf("closing twice: %v", err)
	}
	if _, err := db.Get(context.Background(), "k"); err == nil || !strings.Contains(err.Error(), "closed") {
		t.Errorf("a closed client: %v", err)
	}
}

func TestGRPCToAnHTTPPort(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	defer server.Close()
	_, err := Connect(context.Background(), "ssdiskdb://key@"+server.Listener.Addr().String()+"/app")
	if err == nil || !strings.Contains(err.Error(), "WithTransport(HTTP)") {
		t.Errorf("got %v", err)
	}
}
