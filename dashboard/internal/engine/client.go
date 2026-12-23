package engine

import (
	"context"
	"errors"
	"net"
	"os"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
)

// Client shares one gRPC connection across dashboard requests. Read the token on
// each RPC so the engine can start after the dashboard or replace its token.
type Client struct {
	pb.SSDiskDBAdminClient
	conn *grpc.ClientConn
}

func Open(address, tokenFile string) (*Client, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, err
	}
	if host == "localhost" {
		host = "127.0.0.1"
	}
	if !net.ParseIP(host).IsLoopback() {
		return nil, errors.New("admin listener must be on loopback")
	}
	credentials := func(ctx context.Context) (context.Context, error) {
		token, err := os.ReadFile(tokenFile)
		if err != nil {
			return nil, errors.New("cannot read engine admin token")
		}
		actor, _ := ctx.Value(actorKey{}).(string)
		return metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+strings.TrimSpace(string(token)), "x-ssdiskdb-actor", actor), nil
	}
	stream := func(ctx context.Context, desc *grpc.StreamDesc, cc *grpc.ClientConn, method string, next grpc.Streamer, opts ...grpc.CallOption) (grpc.ClientStream, error) {
		ctx, err := credentials(ctx)
		if err != nil {
			return nil, err
		}
		return next(ctx, desc, cc, method, opts...)
	}
	auth := func(ctx context.Context, method string, req, reply any, cc *grpc.ClientConn, next grpc.UnaryInvoker, opts ...grpc.CallOption) error {
		ctx, err := credentials(ctx)
		if err != nil {
			return err
		}
		if strings.HasSuffix(method, "/ManageBackups") {
			return next(ctx, method, req, reply, cc, opts...)
		}
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		return next(ctx, method, req, reply, cc, opts...)
	}
	// The admin listener is on loopback. Fixed, modest HTTP/2 windows avoid
	// growing receive buffers during long streamed backup downloads.
	options := []grpc.DialOption{
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithInitialWindowSize(256 << 10),
		grpc.WithInitialConnWindowSize(1 << 20),
		grpc.WithUnaryInterceptor(auth), grpc.WithStreamInterceptor(stream),
	}
	if os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") != "" || os.Getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT") != "" {
		options = append(options, grpc.WithStatsHandler(traceStats{}))
	}
	conn, err := grpc.NewClient("passthrough:///"+net.JoinHostPort(host, port), options...)
	if err != nil {
		return nil, err
	}
	return &Client{pb.NewSSDiskDBAdminClient(conn), conn}, nil
}

type actorKey struct{}

func WithActor(ctx context.Context, name string) context.Context {
	return context.WithValue(ctx, actorKey{}, name)
}
func (c *Client) Close() error { return c.conn.Close() }
