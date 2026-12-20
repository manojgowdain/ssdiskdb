// Package ssdiskdb is a client for SSDiskDB, a disk-based key-value database
// with Redis-like data types. It talks to the server's HTTP port.
//
//	db, err := ssdiskdb.Connect(ctx, "ssdiskdb://<api-key>@localhost:8971/my-app")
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
const Version = "0.2.0"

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
	http    *http.Client
	timeout time.Duration
}

// Option configures a Client.
type Option func(*config)

type config struct {
	apiKey     string
	serverID   string
	timeout    time.Duration
	tlsConfig  *tls.Config
	httpClient *http.Client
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
// connections. It cannot be combined with WithTLSConfig.
func WithHTTPClient(httpClient *http.Client) Option {
	return func(c *config) { c.httpClient = httpClient }
}

// New creates a client without contacting the server. The URL is one of
//
//	ssdiskdb://<api-key>@<host>:<port>/<server-id>        (HTTP, not encrypted)
//	ssdiskdb+https://<api-key>@<host>:<port>/<server-id>  (HTTPS)
//	https://<host>:<port>                                 (with WithAPIKey and WithServerID)
func New(url string, opts ...Option) (*Client, error) {
	cfg := config{timeout: defaultTimeout}
	for _, opt := range opts {
		opt(&cfg)
	}
	target, err := parseURL(url, cfg.apiKey, cfg.serverID)
	if err != nil {
		return nil, err
	}
	if cfg.httpClient != nil && cfg.tlsConfig != nil {
		return nil, fmt.Errorf("%w: WithTLSConfig and WithHTTPClient cannot be combined", ErrInvalidConfig)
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

// Close closes the idle connections. It always returns nil.
func (c *Client) Close() error {
	c.http.CloseIdleConnections()
	return nil
}

// Handshake checks that the server is reachable and accepts the API key and
// server ID.
func (c *Client) Handshake(ctx context.Context) error {
	_, err := c.request(ctx, read, "handshake", http.MethodGet, "/api/handshake", nil)
	return err
}

// Heartbeat marks this client as active in the server's dashboard. Nothing else
// depends on it.
func (c *Client) Heartbeat(ctx context.Context) error {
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
	if c.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, c.timeout)
		defer cancel()
	}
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
