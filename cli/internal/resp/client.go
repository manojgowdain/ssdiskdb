// Package resp is a small RESP2 client for `ssdiskdb migrate`: it reads
// from Redis and can write to a Redis-protocol target such as SSDiskDB's
// RESP listener. Port of legacy/node-0.x/core/resp/client.ts.
package resp

import (
	"bufio"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Error is an error reply from the server (-ERR …, -WRONGTYPE …, -LOADING …).
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

// Reply values: string (simple string), []byte (bulk), nil (null), int64,
// []any (array) or *Error (only inside Pipeline results).

// Target is a parsed redis:// or rediss:// URL.
type Target struct {
	Host     string
	Port     int
	Secure   bool
	Username string
	Password string
	Database int
}

// ParseURL reads redis://[user[:password]@]host[:port][/db] (rediss:// for TLS).
func ParseURL(raw string) (Target, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return Target{}, fmt.Errorf("not a valid Redis URL: %s", Redact(raw))
	}
	if u.Scheme != "redis" && u.Scheme != "rediss" {
		return Target{}, errors.New("redis URLs start with redis:// or rediss://")
	}
	t := Target{Host: u.Hostname(), Port: 6379, Secure: u.Scheme == "rediss"}
	if t.Host == "" {
		t.Host = "127.0.0.1"
	}
	if p := u.Port(); p != "" {
		if t.Port, err = strconv.Atoi(p); err != nil || t.Port < 1 || t.Port > 65535 {
			return Target{}, errors.New("the port in a Redis URL must be a number from 1 to 65535")
		}
	}
	if u.User != nil {
		t.Username = u.User.Username()
		t.Password, _ = u.User.Password()
	}
	if db := strings.TrimPrefix(u.Path, "/"); db != "" {
		if t.Database, err = strconv.Atoi(db); err != nil || t.Database < 0 {
			return Target{}, errors.New("the database in a Redis URL must be a number")
		}
	}
	return t, nil
}

var passwordInURL = regexp.MustCompile(`(//[^:/@]*:)[^@]*@`)

// Redact replaces a URL's password, for logs and reports.
func Redact(raw string) string { return passwordInURL.ReplaceAllString(raw, "$1***@") }

// Client is one connection. Calls are serialized; it reconnects on demand.
type Client struct {
	URL     string
	target  Target
	timeout time.Duration
	mu      sync.Mutex
	conn    net.Conn
	rd      *bufio.Reader
}

// Dial connects, authenticates with the URL's credentials and selects its database.
func Dial(raw string, timeout time.Duration) (*Client, error) {
	t, err := ParseURL(raw)
	if err != nil {
		return nil, err
	}
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	c := &Client{URL: raw, target: t, timeout: timeout}
	if err := c.connect(); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *Client) connect() error {
	addr := net.JoinHostPort(c.target.Host, strconv.Itoa(c.target.Port))
	dialer := &net.Dialer{Timeout: c.timeout}
	var conn net.Conn
	var err error
	if c.target.Secure {
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, &tls.Config{ServerName: c.target.Host, MinVersion: tls.VersionTLS12})
	} else {
		conn, err = dialer.Dial("tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("cannot connect to %s: %w", Redact(c.URL), err)
	}
	c.conn, c.rd = conn, bufio.NewReaderSize(conn, 64<<10)
	if c.target.Password != "" {
		args := []any{"AUTH", c.target.Password}
		if c.target.Username != "" {
			args = []any{"AUTH", c.target.Username, c.target.Password}
		}
		if _, err := c.call(args); err != nil {
			c.drop()
			return fmt.Errorf("AUTH failed for %s: %w", Redact(c.URL), err)
		}
	}
	if c.target.Database != 0 {
		if _, err := c.call([]any{"SELECT", c.target.Database}); err != nil {
			c.drop()
			return fmt.Errorf("SELECT %d failed: %w", c.target.Database, err)
		}
	}
	return nil
}

func (c *Client) drop() {
	if c.conn != nil {
		_ = c.conn.Close()
	}
	c.conn, c.rd = nil, nil
}

// EnsureConnected reconnects after a dropped connection.
func (c *Client) EnsureConnected() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != nil {
		return nil
	}
	return c.connect()
}

// Close closes the connection.
func (c *Client) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.drop()
	return nil
}

// Call sends one command. An error reply comes back as *Error.
func (c *Client) Call(args ...any) (any, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		if err := c.connect(); err != nil {
			return nil, err
		}
	}
	return c.call(args)
}

func (c *Client) call(args []any) (any, error) {
	replies, err := c.roundTrip([][]any{args})
	if err != nil {
		return nil, err
	}
	if e, ok := replies[0].(*Error); ok {
		return nil, e
	}
	return replies[0], nil
}

// Pipeline sends several commands at once; error replies are *Error items.
func (c *Client) Pipeline(commands [][]any) ([]any, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		if err := c.connect(); err != nil {
			return nil, err
		}
	}
	return c.roundTrip(commands)
}

func (c *Client) roundTrip(commands [][]any) ([]any, error) {
	var buf []byte
	for _, args := range commands {
		buf = appendCommand(buf, args)
	}
	_ = c.conn.SetDeadline(time.Now().Add(c.timeout))
	if _, err := c.conn.Write(buf); err != nil {
		c.drop()
		return nil, err
	}
	out := make([]any, len(commands))
	for i := range commands {
		reply, err := readReply(c.rd)
		if err != nil {
			c.drop()
			return nil, err
		}
		out[i] = reply
	}
	return out, nil
}

func appendCommand(buf []byte, args []any) []byte {
	buf = append(buf, '*')
	buf = strconv.AppendInt(buf, int64(len(args)), 10)
	buf = append(buf, '\r', '\n')
	for _, arg := range args {
		var b []byte
		switch v := arg.(type) {
		case []byte:
			b = v
		case string:
			b = []byte(v)
		case int:
			b = strconv.AppendInt(nil, int64(v), 10)
		case int64:
			b = strconv.AppendInt(nil, v, 10)
		case float64:
			b = strconv.AppendFloat(nil, v, 'g', -1, 64)
		default:
			b = fmt.Append(nil, v)
		}
		buf = append(buf, '$')
		buf = strconv.AppendInt(buf, int64(len(b)), 10)
		buf = append(buf, '\r', '\n')
		buf = append(buf, b...)
		buf = append(buf, '\r', '\n')
	}
	return buf
}

func readLine(r *bufio.Reader) (string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return "", err
	}
	if !strings.HasSuffix(line, "\r\n") {
		return "", errors.New("malformed RESP line")
	}
	return line[:len(line)-2], nil
}

func readReply(r *bufio.Reader) (any, error) {
	line, err := readLine(r)
	if err != nil {
		return nil, err
	}
	if line == "" {
		return nil, errors.New("empty RESP reply")
	}
	body := line[1:]
	switch line[0] {
	case '+':
		return body, nil
	case '-':
		return &Error{Message: body}, nil
	case ':':
		return strconv.ParseInt(body, 10, 64)
	case '$':
		n, err := strconv.Atoi(body)
		if err != nil {
			return nil, err
		}
		if n < 0 {
			return nil, nil
		}
		b := make([]byte, n+2)
		if _, err := io.ReadFull(r, b); err != nil {
			return nil, err
		}
		return b[:n], nil
	case '*':
		n, err := strconv.Atoi(body)
		if err != nil {
			return nil, err
		}
		if n < 0 {
			return nil, nil
		}
		items := make([]any, n)
		for i := range items {
			if items[i], err = readReply(r); err != nil {
				return nil, err
			}
		}
		return items, nil
	}
	return nil, fmt.Errorf("unexpected RESP reply %q", line)
}

// Text is a reply as a string (bulk, simple string or number).
func Text(reply any) string {
	switch v := reply.(type) {
	case []byte:
		return string(v)
	case string:
		return v
	case int64:
		return strconv.FormatInt(v, 10)
	case nil:
		return ""
	}
	return fmt.Sprint(reply)
}

// Bytes is a reply as bytes.
func Bytes(reply any) []byte {
	if b, ok := reply.([]byte); ok {
		return b
	}
	return []byte(Text(reply))
}

// Int is a reply as an integer.
func Int(reply any) int64 {
	switch v := reply.(type) {
	case int64:
		return v
	default:
		n, _ := strconv.ParseInt(Text(reply), 10, 64)
		return n
	}
}

// Array is a reply as an array (nil for anything else).
func Array(reply any) []any {
	a, _ := reply.([]any)
	return a
}
