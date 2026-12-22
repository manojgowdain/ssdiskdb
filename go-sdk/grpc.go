package ssdiskdb

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync/atomic"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/backoff"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/keepalive"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/stats"
	"google.golang.org/grpc/status"

	"github.com/manojgowdain/ssdiskdb-go/internal/pb"
)

// maxMessageBytes is what the server accepts, and more than gRPC's default of
// 4 MiB for answers.
const maxMessageBytes = 16 << 20

// grpcTransport is one HTTP/2 connection shared by every call. It is opened by
// the first call and opened again when it breaks.
type grpcTransport struct {
	connection *grpc.ClientConn
	service    pb.SSDiskDBClient
	metadata   metadata.MD
	apiKey     string
	address    string
}

func newGRPCTransport(target target, tlsConfig *tls.Config) (*grpcTransport, error) {
	security := insecure.NewCredentials()
	if target.secure {
		if tlsConfig == nil {
			tlsConfig = &tls.Config{MinVersion: tls.VersionTLS12}
		}
		security = credentials.NewTLS(tlsConfig)
	}
	address := net.JoinHostPort(target.host, target.port)
	reconnect := backoff.Config{BaseDelay: 100 * time.Millisecond, Multiplier: 1.6, Jitter: 0.2, MaxDelay: 2 * time.Second}
	connection, err := grpc.NewClient(address,
		grpc.WithTransportCredentials(security),
		grpc.WithConnectParams(grpc.ConnectParams{Backoff: reconnect, MinConnectTimeout: defaultDialTimeout}),
		grpc.WithKeepaliveParams(keepalive.ClientParameters{Time: time.Minute, Timeout: 20 * time.Second}),
		grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(maxMessageBytes), grpc.MaxCallSendMsgSize(maxMessageBytes)),
		// gRPC must never repeat a call by itself: a write could be applied twice.
		grpc.WithDisableRetry(),
		grpc.WithDisableServiceConfig(),
		grpc.WithStatsHandler(sentTracker{}),
	)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid host in connection URL", ErrInvalidConfig)
	}
	return &grpcTransport{
		connection: connection,
		service:    pb.NewSSDiskDBClient(connection),
		metadata:   metadata.Pairs("authorization", "Bearer "+target.apiKey, "x-ssdiskdb-server-id", target.serverID),
		apiKey:     target.apiKey,
		address:    address,
	}, nil
}

func (t *grpcTransport) close() error {
	if err := t.connection.Close(); err != nil && !errors.Is(err, grpc.ErrClientConnClosing) {
		return err
	}
	return nil
}

func (t *grpcTransport) handshake(ctx context.Context, serverID string) (version string, err error) {
	err = t.run(ctx, read, "handshake", func(ctx context.Context) error {
		answer, err := t.service.Handshake(ctx, &pb.HandshakeRequest{ServerId: serverID})
		if err == nil && !answer.GetAccepted() {
			return status.Error(codes.Unauthenticated, "the server rejected the handshake")
		}
		version = answer.GetServerVersion()
		return err
	})
	return version, err
}

// call runs one operation of the catalog through the Call RPC.
func (t *grpcTransport) call(ctx context.Context, kind access, action string, arguments []byte) (json.RawMessage, error) {
	var result json.RawMessage
	err := t.run(ctx, kind, action, func(ctx context.Context) error {
		answer, err := t.service.Call(ctx, &pb.CallRequest{Method: action, ArgsJson: string(arguments)})
		result = json.RawMessage(answer.GetResultJson())
		return err
	})
	if err != nil {
		return nil, err
	}
	if len(result) == 0 {
		return json.RawMessage(`{"` + tagKey + `":"undefined"}`), nil
	}
	return result, nil
}

// run makes one RPC, and repeats it once if it is a read that lost its connection.
func (t *grpcTransport) run(ctx context.Context, kind access, action string, rpc func(context.Context) error) error {
	ctx = metadata.NewOutgoingContext(ctx, t.metadata)
	for attempt := 0; ; attempt++ {
		var sent atomic.Bool
		err := rpc(context.WithValue(ctx, sentKey{}, &sent))
		if err == nil {
			return nil
		}
		if attempt == 0 && kind == read && sent.Load() && ctx.Err() == nil && status.Code(err) == codes.Unavailable {
			continue
		}
		return t.translate(err, kind, action, sent.Load())
	}
}

func (t *grpcTransport) translate(err error, kind access, action string, sent bool) error {
	answer := status.Convert(err)
	message := strings.ReplaceAll(answer.Message(), t.apiKey, "<redacted>")
	lost := func(cause error) error {
		return &ConnectionError{OutcomeUnknown: kind == write && sent, Err: cause}
	}
	if strings.Contains(message, "server preface") || strings.Contains(message, "unexpected HTTP status code received from server: 404") {
		return &ConnectionError{Err: fmt.Errorf("%s does not answer with gRPC; in SSDiskDB 1.0 ssdiskdb:// URLs use the gRPC port "+
			"(8972 by default), and WithTransport(HTTP) uses the HTTP port: %s", t.address, message)}
	}
	switch answer.Code() {
	case codes.DeadlineExceeded:
		return lost(fmt.Errorf("%w: %s", context.DeadlineExceeded, message))
	case codes.Canceled:
		if errors.Is(err, grpc.ErrClientConnClosing) || strings.Contains(message, "client connection is closing") {
			return lost(errors.New("the client is closed"))
		}
		return lost(fmt.Errorf("%w: %s", context.Canceled, message))
	case codes.Unavailable, codes.Unknown:
		return lost(errors.New(message))
	case codes.Unauthenticated, codes.PermissionDenied:
		return fmt.Errorf("%w: %s", ErrAuthentication, message)
	case codes.InvalidArgument:
		return &OperationError{Action: action, Status: 400, Message: message}
	case codes.ResourceExhausted:
		return &OperationError{Action: action, Status: 413, Message: message}
	}
	return &OperationError{Action: action, Status: 500, Message: message}
}

// sentTracker notes in the call's context that a request left for the server.
// A call that fails without that was certainly not applied.
type sentTracker struct{}

type sentKey struct{}

func (sentTracker) TagRPC(ctx context.Context, _ *stats.RPCTagInfo) context.Context { return ctx }

func (sentTracker) HandleRPC(ctx context.Context, event stats.RPCStats) {
	sent, ok := ctx.Value(sentKey{}).(*atomic.Bool)
	if !ok {
		return
	}
	switch event.(type) {
	case *stats.Begin:
		// Also of a second attempt, which gRPC only makes when the server did
		// not process the first one.
		sent.Store(false)
	case *stats.OutHeader:
		sent.Store(true)
	}
}

func (sentTracker) TagConn(ctx context.Context, _ *stats.ConnTagInfo) context.Context { return ctx }

func (sentTracker) HandleConn(context.Context, stats.ConnStats) {}
