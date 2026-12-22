// Package engine connects the CLI to the engine's admin API: gRPC on a loopback
// port (8973 by default), authenticated with the token in <data dir>/admin.token.
package engine

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

// Target says which engine to reach. Empty fields take their defaults.
type Target struct {
	Admin     string // host:port of the admin listener
	TokenFile string // file holding the admin token
	DataDir   string // the engine's data folder; its admin.token is used
}

// Client is an admin API connection.
type Client struct {
	pb.SSDiskDBAdminClient
	conn *grpc.ClientConn
}

// Close closes the connection.
func (c *Client) Close() error { return c.conn.Close() }

// Resolve fills in the defaults: --admin, else SSDISKDB_ENGINE_ADMIN_ADDR, else
// 127.0.0.1:SSDISKDB_ADMIN_PORT (8973). The token comes from --token-file, else
// SSDISKDB_ENGINE_ADMIN_TOKEN_FILE, else admin.token in --path, else in the
// first data folder that has one: SSDISKDB_DATA_DIR, the native service home
// (SSDISKDB_SERVICE_HOME or ~/.ssdiskdb), then /var/lib/ssdiskdb on Linux.
func Resolve(t Target) (Target, error) {
	if t.Admin == "" {
		t.Admin = os.Getenv("SSDISKDB_ENGINE_ADMIN_ADDR")
	}
	if t.Admin == "" {
		port := os.Getenv("SSDISKDB_ADMIN_PORT")
		if port == "" {
			port = "8973"
		}
		t.Admin = net.JoinHostPort("127.0.0.1", port)
	}
	if t.TokenFile == "" {
		t.TokenFile = os.Getenv("SSDISKDB_ENGINE_ADMIN_TOKEN_FILE")
	}
	if t.TokenFile == "" && t.DataDir != "" {
		t.TokenFile = filepath.Join(t.DataDir, "admin.token")
	}
	if t.TokenFile == "" {
		for _, dir := range dataDirs() {
			candidate := filepath.Join(dir, "admin.token")
			if _, err := os.Stat(candidate); err == nil {
				t.TokenFile = candidate
				break
			}
		}
	}
	if t.TokenFile == "" {
		return t, errors.New("cannot find the engine admin token (admin.token). Start the engine, or pass --path <data folder> or --token-file <file>")
	}
	return t, nil
}

// DefaultDataDir is the data folder used when none is given: SSDISKDB_DATA_DIR,
// the service home's data folder, or ~/.ssdiskdb/data.
func DefaultDataDir() string {
	if dirs := dataDirs(); len(dirs) > 0 {
		return dirs[0]
	}
	return filepath.Join(".ssdiskdb", "data")
}

func dataDirs() []string {
	var dirs []string
	if dir := os.Getenv("SSDISKDB_DATA_DIR"); dir != "" {
		dirs = append(dirs, dir)
	}
	if home := os.Getenv("SSDISKDB_SERVICE_HOME"); home != "" {
		dirs = append(dirs, filepath.Join(home, "data"))
	} else if u, err := user.Current(); err == nil && u.HomeDir != "" {
		dirs = append(dirs, filepath.Join(u.HomeDir, ".ssdiskdb", "data"))
	}
	if runtime.GOOS == "linux" {
		dirs = append(dirs, "/var/lib/ssdiskdb/data")
	}
	return dirs
}

// Open resolves t and connects. The admin listener must be on loopback.
func Open(t Target) (*Client, error) {
	t, err := Resolve(t)
	if err != nil {
		return nil, err
	}
	host, port, err := net.SplitHostPort(t.Admin)
	if err != nil {
		return nil, fmt.Errorf("admin address %q: %w", t.Admin, err)
	}
	if host == "localhost" {
		host = "127.0.0.1"
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		return nil, errors.New("the engine admin listener must be on loopback (127.0.0.1 or ::1)")
	}
	raw, err := os.ReadFile(t.TokenFile)
	if err != nil {
		return nil, fmt.Errorf("cannot read the engine admin token %s: %w", t.TokenFile, err)
	}
	token := strings.TrimSpace(string(raw))
	actor := "cli"
	if u, err := user.Current(); err == nil && u.Username != "" {
		actor = "cli:" + u.Username
	}
	auth := func(ctx context.Context, method string, req, reply any, cc *grpc.ClientConn, next grpc.UnaryInvoker, opts ...grpc.CallOption) error {
		ctx = metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+token, "x-ssdiskdb-actor", actor)
		return next(ctx, method, req, reply, cc, opts...)
	}
	// Streams (backup files, pub/sub) carry the same token.
	stream := func(ctx context.Context, desc *grpc.StreamDesc, cc *grpc.ClientConn, method string, next grpc.Streamer, opts ...grpc.CallOption) (grpc.ClientStream, error) {
		ctx = metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+token, "x-ssdiskdb-actor", actor)
		return next(ctx, desc, cc, method, opts...)
	}
	conn, err := grpc.NewClient("passthrough:///"+net.JoinHostPort(host, port),
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithUnaryInterceptor(auth), grpc.WithStreamInterceptor(stream))
	if err != nil {
		return nil, err
	}
	return &Client{pb.NewSSDiskDBAdminClient(conn), conn}, nil
}

// Message turns a gRPC error into the engine's own message, without the
// "rpc error: code = …" prefix.
func Message(err error) error {
	if s, ok := status.FromError(err); ok {
		if s.Message() == "" || strings.Contains(s.Message(), "connection refused") || strings.Contains(s.Message(), "actively refused") {
			return fmt.Errorf("cannot reach the engine admin API: is the engine running? (%s)", s.Message())
		}
		return errors.New(s.Message())
	}
	return err
}
