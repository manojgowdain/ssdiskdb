// Package ssdiskdb is a client for SSDiskDB, a disk-based key-value database
// with Redis-like data types. It talks to the server over gRPC, or over its HTTP
// API if asked to.
//
//	db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8972/my-app")
//	if err != nil {
//		return err
//	}
//	defer db.Close()
//
//	_, err = db.Set(ctx, "user:1", User{Name: "Asha"}, ssdiskdb.TTL(time.Minute))
//	user, err := ssdiskdb.GetAs[User](ctx, db, "user:1")
//	if errors.Is(err, ssdiskdb.ErrNotFound) {
//		// no such key
//	}
//
// # Values
//
// A value to store may be nil, a bool, a number, a string, a []byte, or
// anything encoding/json can marshal. Values come back as nil, bool, float64,
// string, []byte, []any or map[string]any; [Decode] and [GetAs] convert them to
// your own types.
//
// A []byte comes back unchanged as the whole value of a string key, hash field
// or JSON document. The server does not keep bytes inside lists, sets, stream
// fields or objects; encode them yourself there, for example with base64.
//
// # Namespaces
//
// A client works in the namespace of its server ID. It does not see the keys of
// other server IDs, nor the main keyspace that Redis clients use by default.
package ssdiskdb

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"strings"
	"sync/atomic"
	"time"
)

// Version is the version of this package.
const Version = "1.0.0-rc.1"

const (
	defaultTimeout     = 30 * time.Second
	defaultDialTimeout = 5 * time.Second

	// The server (Node.js) closes a connection after 5 idle seconds. Dropping
	// it earlier on this side avoids writing to a connection being closed.
	idleTimeout = 4 * time.Second

	maxIdleConnections = 32
)

// Client is a connection to one server under one server ID (namespace). It is
// safe for concurrent use; create one and share it.
type Client struct {
	target  target
	http    *http.Client   // nil with gRPC
	grpc    *grpcTransport // nil with HTTP
	timeout time.Duration
	version atomic.Value // string, set by Handshake
}

// Transport is how a Client talks to the server; see WithTransport.
type Transport string

const (
	// GRPC is the default for ssdiskdb:// URLs; the server's port is 8972.
	GRPC Transport = "grpc"
	// HTTP is the HTTP API without encryption; the server's port is 8971.
	HTTP Transport = "http"
	// HTTPS is the HTTP API with TLS.
	HTTPS Transport = "https"
)

// Option configures a Client.
type Option func(*config)

type config struct {
	transport  Transport
	apiKey     string
	serverID   string
	timeout    time.Duration
	tlsConfig  *tls.Config
	httpClient *http.Client
}

// WithTransport selects the transport of an ssdiskdb:// URL. The default is GRPC.
func WithTransport(transport Transport) Option {
	return func(c *config) { c.transport = transport }
}

// WithAPIKey sets the API key, replacing the one in the URL.
func WithAPIKey(key string) Option {
	return func(c *config) { c.apiKey = key }
}

// WithServerID sets the server ID, replacing the one in the URL.
func WithServerID(id string) Option {
	return func(c *config) { c.serverID = id }
}

// WithTimeout limits each call, in addition to its context. The default is 30
// seconds; 0 means no limit.
func WithTimeout(timeout time.Duration) Option {
	return func(c *config) { c.timeout = timeout }
}

// WithTLSConfig sets the TLS configuration, for example for a private CA.
func WithTLSConfig(tlsConfig *tls.Config) Option {
	return func(c *config) { c.tlsConfig = tlsConfig }
}

// WithHTTPClient replaces the HTTP client, for example to use a proxy. Keep its
// idle connection timeout below 5 seconds, after which the server closes idle
// connections. It cannot be combined with WithTLSConfig, nor used with gRPC.
func WithHTTPClient(httpClient *http.Client) Option {
	return func(c *config) { c.httpClient = httpClient }
}

// New creates a client without contacting the server. The URL is one of
//
//	ssdiskdb://<api-key>@<host>/<server-id>               (gRPC with TLS on port 443)
//	ssdiskdb://<api-key>@<host>:<port>/<server-id>        (gRPC, with TLS unless the host is this computer)
//	ssdiskdb+https://<api-key>@<host>:<port>/<server-id>  (HTTPS; also +http and +grpc, not encrypted)
//	https://<host>:<port>                                 (HTTPS, with WithAPIKey and WithServerID)
//
// ?tls=true or ?tls=false at the end of a gRPC URL turns TLS on or off, and
// WithTransport selects HTTP or HTTPS for an ssdiskdb:// URL.
func New(url string, opts ...Option) (*Client, error) {
	cfg := config{timeout: defaultTimeout}
	for _, opt := range opts {
		opt(&cfg)
	}
	target, err := parseURL(url, cfg.apiKey, cfg.serverID, cfg.transport)
	if err != nil {
		return nil, err
	}
	if cfg.httpClient != nil && cfg.tlsConfig != nil {
		return nil, fmt.Errorf("%w: WithTLSConfig and WithHTTPClient cannot be combined", ErrInvalidConfig)
	}
	if target.transport == GRPC {
		if cfg.httpClient != nil {
			return nil, fmt.Errorf("%w: WithHTTPClient needs WithTransport(HTTP) or WithTransport(HTTPS)", ErrInvalidConfig)
		}
		if cfg.tlsConfig != nil && !target.secure {
			return nil, fmt.Errorf("%w: WithTLSConfig needs TLS: add ?tls=true to the connection URL", ErrInvalidConfig)
		}
		transport, err := newGRPCTransport(target, cfg.tlsConfig)
		if err != nil {
			return nil, err
		}
		return &Client{target: target, grpc: transport, timeout: cfg.timeout}, nil
	}
	if cfg.httpClient == nil {
		cfg.httpClient = newHTTPClient(cfg.tlsConfig)
	}
	return &Client{target: target, http: cfg.httpClient, timeout: cfg.timeout}, nil
}

// Connect creates a client and checks that the server is reachable and accepts
// the API key. See New for the URL.
func Connect(ctx context.Context, url string, opts ...Option) (*Client, error) {
	client, err := New(url, opts...)
	if err != nil {
		return nil, err
	}
	if err := client.Handshake(ctx); err != nil {
		client.Close()
		return nil, err
	}
	return client, nil
}

func newHTTPClient(tlsConfig *tls.Config) *http.Client {
	return &http.Client{
		Transport: &http.Transport{
			DialContext:         (&net.Dialer{Timeout: defaultDialTimeout}).DialContext,
			TLSClientConfig:     tlsConfig,
			TLSHandshakeTimeout: defaultDialTimeout,
			MaxIdleConnsPerHost: maxIdleConnections,
			IdleConnTimeout:     idleTimeout,
		},
		// A redirect is not an answer of SSDiskDB; following it would send the
		// API key elsewhere.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Close closes the connections. A client must not be used afterwards.
func (c *Client) Close() error {
	if c.grpc != nil {
		return c.grpc.close()
	}
	c.http.CloseIdleConnections()
	return nil
}

// Handshake checks that the server is reachable and accepts the API key and
// server ID.
func (c *Client) Handshake(ctx context.Context) error {
	if c.grpc != nil {
		ctx, cancel := c.withTimeout(ctx)
		defer cancel()
		version, err := c.grpc.handshake(ctx, c.target.serverID)
		if err == nil {
			c.version.Store(version)
		}
		return err
	}
	data, err := c.request(ctx, read, "handshake", http.MethodGet, "/api/handshake", nil)
	if err != nil {
		return err
	}
	var answer struct {
		ServerVersion string `json:"server_version"`
	}
	if json.Unmarshal(data, &answer) == nil {
		c.version.Store(answer.ServerVersion)
	}
	return nil
}

// ServerVersion returns the server's version, known after Connect or Handshake.
// It is empty before that, and with a server older than 1.0.
func (c *Client) ServerVersion() string {
	version, _ := c.version.Load().(string)
	return version
}

// withTimeout applies the client's own limit to a call.
func (c *Client) withTimeout(ctx context.Context) (context.Context, context.CancelFunc) {
	if c.timeout > 0 {
		return context.WithTimeout(ctx, c.timeout)
	}
	return ctx, func() {}
}

// Heartbeat marks this client as active in the server's dashboard. Nothing else
// depends on it.
func (c *Client) Heartbeat(ctx context.Context) error {
	if c.grpc != nil {
		// The gRPC contract has no heartbeat; a handshake is an authenticated call too.
		return c.Handshake(ctx)
	}
	body, err := marshalASCII(map[string]any{"serverId": c.target.serverID})
	if err != nil {
		return err
	}
	_, err = c.request(ctx, read, "heartbeat", http.MethodPost, "/api/heartbeat", body)
	return err
}

// Do calls a server operation by its own name with positional arguments, for
// operations newer than this client. It is always treated as a write.
func (c *Client) Do(ctx context.Context, action string, args ...any) (any, error) {
	return queryValue(ctx, c, write, action, args...)
}

// access tells whether a failed request may be repeated: a read once, a write
// never, because the server could have applied it already.
type access bool

const (
	read  access = true
	write access = false
)

// call runs one operation and returns its raw result.
func (c *Client) call(ctx context.Context, kind access, action string, args []any) (json.RawMessage, error) {
	encoded, err := encode(args)
	if err != nil {
		return nil, err
	}
	return c.callWire(ctx, kind, action, encoded)
}

// DoWire forwards already-tagged wire arguments and preserves the raw result.
// Dashboard callers use it to distinguish missing values, nulls and buffers.
func (c *Client) DoWire(ctx context.Context, action string, args []any) (json.RawMessage, error) {
	if args == nil {
		args = []any{}
	}
	return c.callWire(ctx, write, action, args)
}

func (c *Client) callWire(ctx context.Context, kind access, action string, encoded any) (json.RawMessage, error) {
	if c.grpc != nil {
		arguments, err := json.Marshal(encoded)
		if err != nil {
			return nil, err
		}
		ctx, cancel := c.withTimeout(ctx)
		defer cancel()
		return c.grpc.call(ctx, kind, action, arguments)
	}
	body, err := marshalASCII(map[string]any{"action": action, "args": encoded, "wire": 2})
	if err != nil {
		return nil, err
	}
	data, err := c.request(ctx, kind, action, http.MethodPost, "/api/rpc", body)
	if err != nil {
		return nil, err
	}
	var answer struct {
		Result json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(data, &answer); err != nil || answer.Result == nil {
		return nil, errNotSSDiskDB
	}
	return answer.Result, nil
}

var errNotSSDiskDB = errors.New("ssdiskdb: the answer is not from an SSDiskDB server; check the host and the HTTP port")

// request sends one HTTP request and returns the body of a 200 answer.
func (c *Client) request(ctx context.Context, kind access, action, method, path string, body []byte) ([]byte, error) {
	ctx, cancel := c.withTimeout(ctx)
	defer cancel()
	result := c.exchange(ctx, method, path, body)
	if result.err != nil && result.reused && kind == read && ctx.Err() == nil {
		// The server may have closed the reused connection while it was idle.
		c.http.CloseIdleConnections()
		result = c.exchange(ctx, method, path, body)
	}
	if result.err != nil {
		return nil, &ConnectionError{OutcomeUnknown: kind == write && result.sent, Err: result.err}
	}

	message := strings.TrimSpace(string(result.body))
	switch result.status {
	case http.StatusOK:
		return result.body, nil
	case http.StatusForbidden:
		return nil, fmt.Errorf("%w: %s", ErrAuthentication, message)
	case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		// SSDiskDB does not use these: a proxy lost the server.
		err := fmt.Errorf("a proxy answered with HTTP status %d", result.status)
		return nil, &ConnectionError{OutcomeUnknown: kind == write, Err: err}
	}
	return nil, &OperationError{Action: action, Status: result.status, Message: strings.TrimPrefix(message, "RPC Error: ")}
}

type exchangeResult struct {
	status int
	body   []byte
	reused bool // an existing connection was used
	sent   bool // the request may have reached the server
	err    error
}

func (c *Client) exchange(ctx context.Context, method, path string, body []byte) (result exchangeResult) {
	// Atomic, because the transport may call the hook from another goroutine
	// after Do has returned.
	var connected, reused atomic.Bool
	defer func() {
		result.sent = connected.Load()
		result.reused = reused.Load()
	}()
	ctx = httptrace.WithClientTrace(ctx, &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) {
			connected.Store(true)
			reused.Store(info.Reused)
		},
	})

	request, err := http.NewRequestWithContext(ctx, method, c.target.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return exchangeResult{err: err}
	}
	request.Header.Set("X-API-Key", c.target.apiKey)
	request.Header.Set("X-Server-Id", c.target.serverID)
	request.Header.Set("Content-Type", "application/json")

	response, err := c.http.Do(request)
	if err != nil {
		return exchangeResult{err: err}
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	return exchangeResult{status: response.StatusCode, body: data, err: err}
}

// query runs an operation and unmarshals its result. A result of "undefined"
// is ErrNotFound.
func query[T any](ctx context.Context, c *Client, kind access, action string, args ...any) (T, error) {
	var result T
	raw, err := c.call(ctx, kind, action, args)
	if err != nil {
		return result, err
	}
	if isUndefined(raw) {
		return result, ErrNotFound
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return result, fmt.Errorf("ssdiskdb: unexpected result of %s: %w", action, err)
	}
	return result, nil
}

// queryValue is query for a user's value.
func queryValue(ctx context.Context, c *Client, kind access, action string, args ...any) (any, error) {
	result, err := query[wireValue](ctx, c, kind, action, args...)
	return result.value, err
}

// queryValues is query for a list of users' values. Only reads return those.
func queryValues(ctx context.Context, c *Client, action string, args ...any) ([]any, error) {
	result, err := query[[]wireValue](ctx, c, read, action, args...)
	if err != nil {
		return nil, err
	}
	return plainValues(result), nil
}

// queryObject is query for a map of users' values. Only reads return those.
func queryObject(ctx context.Context, c *Client, action string, args ...any) (map[string]any, error) {
	result, err := query[wireValue](ctx, c, read, action, args...)
	if err != nil {
		return nil, err
	}
	return result.object(), nil
}

// writeFlag is for writes that answer 1 or 0.
func writeFlag(ctx context.Context, c *Client, action string, args ...any) (bool, error) {
	result, err := query[int64](ctx, c, write, action, args...)
	return result != 0, err
}

// run is for writes whose result says nothing.
func run(ctx context.Context, c *Client, action string, args ...any) error {
	_, err := c.call(ctx, write, action, args)
	return err
}

func plainValues(wire []wireValue) []any {
	plain := make([]any, len(wire))
	for i, item := range wire {
		plain[i] = item.value
	}
	return plain
}

// list turns a slice, even a nil one, into an argument that is a JSON array.
func list[T any](items []T) []any {
	converted := make([]any, len(items))
	for i, item := range items {
		converted[i] = item
	}
	return converted
}
