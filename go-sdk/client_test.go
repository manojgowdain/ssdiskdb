package ssdiskdb

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

const undefinedResult = `{"$ssdb":"undefined"}`

func TestEncode(t *testing.T) {
	type user struct {
		Name string `json:"name"`
		Age  int    `json:"age,omitempty"`
	}
	tests := []struct {
		value any
		want  string
	}{
		{nil, `null`},
		{Missing, `{"$ssdb":"undefined"}`},
		{[]byte("hi"), `{"$ssdb":"buffer","base64":"aGk="}`},
		{[]any{1, []byte(nil)}, `[1,{"$ssdb":"buffer","base64":""}]`},
		{map[string]any{"a": Missing, "b": 1}, `{"b":1}`},
		{map[string]any{"$ssdb": 1}, `{"$ssdb":"object","value":{"$ssdb":1}}`},
		{map[string]string{"$ssdb": "buffer"}, `{"$ssdb":"object","value":{"$ssdb":"buffer"}}`},
		{user{Name: "Asha"}, `{"name":"Asha"}`},
		{[]string{"é", "🚀"}, `["\u00e9","\ud83d\ude80"]`},
		{1.5, `1.5`},
		{int64(1)<<53 - 1, `9007199254740991`},
		{json.RawMessage(`{"x":[true]}`), `{"x":[true]}`},
	}
	for _, test := range tests {
		encoded, err := encode(test.value)
		if err != nil {
			t.Errorf("encode(%#v): %v", test.value, err)
			continue
		}
		data, err := marshalASCII(encoded)
		if err != nil {
			t.Errorf("marshalASCII(%#v): %v", encoded, err)
			continue
		}
		if string(data) != test.want {
			t.Errorf("encode(%#v) = %s, want %s", test.value, data, test.want)
		}
	}
}

func TestEncodeRefusesValuesThatWouldChange(t *testing.T) {
	for _, value := range []any{int64(1)<<53 + 1, uint64(math.MaxUint64), math.NaN(), math.Inf(1), "\xff", make(chan int)} {
		if _, err := encode([]any{value}); err == nil {
			t.Errorf("encode(%v) succeeded", value)
		}
	}
}

func TestDecodeReversesEncode(t *testing.T) {
	values := []any{
		nil, true, 1.5, "text", []byte{0, 255}, []any{[]byte("x")},
		map[string]any{"$ssdb": "undefined"},
		map[string]any{"$ssdb": map[string]any{"$ssdb": "buffer", "base64": "AA=="}, "x": nil},
	}
	for _, value := range values {
		encoded, err := encode(value)
		if err != nil {
			t.Fatal(err)
		}
		data, err := marshalASCII(encoded)
		if err != nil {
			t.Fatal(err)
		}
		var decoded wireValue
		if err := json.Unmarshal(data, &decoded); err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(decoded.value, value) {
			t.Errorf("%s decoded to %#v, want %#v", data, decoded.value, value)
		}
	}
}

func TestDecodeToType(t *testing.T) {
	type user struct{ Name string }
	got, err := Decode[user](map[string]any{"name": "Asha"})
	if err != nil || got.Name != "Asha" {
		t.Errorf("got %v, %v", got, err)
	}
	if _, err := Decode[int]("text"); err == nil {
		t.Error("decoding a string into an int succeeded")
	}
}

func TestParseURL(t *testing.T) {
	grpcTarget := func(host, port string, secure bool) target {
		return target{transport: GRPC, apiKey: "key", serverID: "app", host: host, port: port, secure: secure}
	}
	httpTarget := func(transport Transport, base string) target {
		return target{transport: transport, apiKey: "key", serverID: "app", baseURL: base}
	}
	tests := []struct {
		url       string
		transport Transport
		want      target
	}{
		// A missing port is a public TLS endpoint, a port on this computer is plaintext.
		{"ssdiskdb://key@db.example/app", "", grpcTarget("db.example", "443", true)},
		{"ssdiskdb://key@localhost/app", GRPC, grpcTarget("localhost", "443", true)},
		{"ssdiskdb://key@db.example:8972/app", "", grpcTarget("db.example", "8972", true)},
		{"ssdiskdb://key@db.example:8972/app?tls=false", "", grpcTarget("db.example", "8972", false)},
		{"ssdiskdb://key@127.0.0.1:8972/app", "", grpcTarget("127.0.0.1", "8972", false)},
		{"ssdiskdb://key@[::1]:8972/app", "", grpcTarget("::1", "8972", false)},
		{"ssdiskdb://key@localhost:8972/app?tls=true", "", grpcTarget("localhost", "8972", true)},
		{"ssdiskdb+grpc://key@db.example/app", "", grpcTarget("db.example", "8972", false)},
		{"ssdiskdb+grpc://key@db.example:1/app?tls=1", "", grpcTarget("db.example", "1", true)},
		{"ssdiskdb://key@db.example:8971/app", HTTP, httpTarget(HTTP, "http://db.example:8971")},
		{"ssdiskdb://key@db.example/app", HTTPS, httpTarget(HTTPS, "https://db.example")},
		{"ssdiskdb+http://key@db.example/app", "", httpTarget(HTTP, "http://db.example:8971")},
		{"ssdiskdb+https://key@[::1]/app", HTTPS, httpTarget(HTTPS, "https://[::1]:8971")},
	}
	for _, test := range tests {
		got, err := parseURL(test.url, "", "", test.transport)
		if err != nil || got != test.want {
			t.Errorf("parseURL(%q, %q) = %+v, %v, want %+v", test.url, test.transport, got, err, test.want)
		}
	}
	zone, err := parseURL("ssdiskdb://key@[::1]:8972/fe80::1%eth0", "", "", "")
	if err != nil || zone.serverID != "fe80::1%eth0" {
		t.Errorf("a server ID with a zone: %+v, %v", zone, err)
	}
	proxy, err := parseURL("https://proxy.example/db/", "key", "app", "")
	if err != nil || proxy != httpTarget(HTTPS, "https://proxy.example/db") {
		t.Errorf("a path behind a proxy: %+v, %v", proxy, err)
	}
}

func TestInvalidConfiguration(t *testing.T) {
	tests := []struct {
		url     string
		message string
		opts    []Option
	}{
		{"ssdiskdb+encry://secret@host:8971/app", "encryption was removed", nil},
		{"ssdiskdb://secret@host:8971/app?key=abc", "encryption was removed", nil},
		{"ssdiskdb://secret@host:8971", "invalid connection URL", nil},
		{"ssdiskdb://secret@host:port/app", "invalid host", nil},
		{"ssdiskdb://secret@host:0/app", "invalid host", nil},
		{"redis://localhost:6379", "invalid connection URL", nil},
		{"http://host:8971", "WithAPIKey", nil},
		{"ssdiskdb://secret@host/app?color=red", `unknown option "color"`, nil},
		{"ssdiskdb://secret@host/app?tls=maybe", "true or false", nil},
		{"ssdiskdb://secret@host/app?tls=true", "set by the transport", []Option{WithTransport(HTTP)}},
		{"ssdiskdb://secret@host/app", "unknown transport", []Option{WithTransport("ftp")}},
		{"ssdiskdb+grpc://secret@host/app", "disagrees", []Option{WithTransport(HTTP)}},
		{"https://host", "disagrees", []Option{WithTransport(GRPC), WithAPIKey("secret")}},
		{"ssdiskdb://secret@host/app", "WithHTTPClient needs", []Option{WithHTTPClient(http.DefaultClient)}},
		{"ssdiskdb://secret@localhost:1/app", "needs TLS", []Option{WithTLSConfig(&tls.Config{})}},
	}
	for _, test := range tests {
		_, err := New(test.url, test.opts...)
		if !errors.Is(err, ErrInvalidConfig) || !strings.Contains(err.Error(), test.message) {
			t.Errorf("New(%q) = %v, want %q", test.url, err, test.message)
		} else if strings.Contains(err.Error(), "secret") {
			t.Errorf("the error shows the API key: %v", err)
		}
	}
}

// stub is a server that gives scripted answers and keeps the request bodies.
type stub struct {
	mu      sync.Mutex
	answers []http.HandlerFunc
	bodies  []string
}

func (s *stub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	s.mu.Lock()
	s.bodies = append(s.bodies, string(body))
	var answer http.HandlerFunc
	if len(s.answers) > 0 {
		answer, s.answers = s.answers[0], s.answers[1:]
	}
	s.mu.Unlock()
	if answer == nil {
		http.Error(w, "unexpected request", http.StatusTeapot)
		return
	}
	answer(w, r)
}

func (s *stub) requests() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.bodies...)
}

func result(json string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"result":`+json+`}`)
	}
}

func answerStatus(code int, message string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(code)
		_, _ = io.WriteString(w, message)
	}
}

// drop closes the connection without an answer.
func drop(http.ResponseWriter, *http.Request) {
	panic(http.ErrAbortHandler)
}

func newStub(t *testing.T, answers ...http.HandlerFunc) (*stub, *Client) {
	t.Helper()
	handler := &stub{answers: answers}
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client, err := New(server.URL, WithAPIKey("key"), WithServerID("app"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return handler, client
}

func TestRequestFormat(t *testing.T) {
	ctx := context.Background()
	server, db := newStub(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/rpc" || r.Header.Get("X-Api-Key") != "key" || r.Header.Get("X-Server-Id") != "app" {
			t.Errorf("unexpected request: %s %v", r.URL.Path, r.Header)
		}
		result(`1`)(w, r)
	})
	stored, err := db.Set(ctx, "é", []byte("v"), TTL(1500*time.Millisecond), IfNotExists())
	if err != nil || !stored {
		t.Fatalf("got %v, %v", stored, err)
	}
	want := `{"action":"set","args":["\u00e9",{"$ssdb":"buffer","base64":"dg=="},{"nx":true,"ttl":1500}],"wire":2}`
	if got := server.requests()[0]; got != want {
		t.Errorf("sent %s, want %s", got, want)
	}
}

// Every method that has more to it than passing its arguments on.
func TestArguments(t *testing.T) {
	ctx := context.Background()
	tests := []struct {
		call   func(*Client) (any, error)
		answer string
		sent   string
		want   any
	}{
		{func(c *Client) (any, error) { return c.MGet(ctx) }, `[]`, `"mget","args":[[]]`, []any{}},
		{func(c *Client) (any, error) { return c.MGet(ctx, "a", "b") }, `[1,{"$ssdb":"undefined"}]`, `"mget","args":[["a","b"]]`, []any{1.0, nil}},
		{func(c *Client) (any, error) { return c.MSet(ctx, map[string]any{"a": 1}, TTL(time.Second)) }, `1`, `"mset","args":[[{"key":"a","ttl":1000,"value":1}]]`, int64(1)},
		{func(c *Client) (any, error) { return c.Expire(ctx, "k", time.Microsecond) }, `true`, `"expire","args":["k",1]`, true},
		{func(c *Client) (any, error) { return c.TTL(ctx, "k") }, `-1`, `"ttl","args":["k"]`, NoExpiry},
		{func(c *Client) (any, error) { return c.TTL(ctx, "k") }, `1500`, `"ttl","args":["k"]`, 1500 * time.Millisecond},
		{func(c *Client) (any, error) { return c.DelType(ctx, "k", "hash") }, `0`, `"del","args":["k",{"type":"hash"}]`, false},
		{func(c *Client) (any, error) { return c.Cas(ctx, "k", Missing, nil) }, `true`, `"cas","args":["k",{"$ssdb":"undefined"},null,{}]`, true},
		{func(c *Client) (any, error) { return c.LPush(ctx, "l") }, `0`, `"lpush","args":["l",[]]`, int64(0)},
		{
			func(c *Client) (any, error) {
				return c.RateLimit(ctx, "api:1", RateLimitOptions{Limit: 3, Period: 3 * time.Second})
			},
			`{"allowed":false,"limit":3,"remaining":0,"retryAfter":1000,"resetAfter":3000}`,
			`"rateLimit","args":["api:1",{"limit":3,"period":3000}]`,
			RateLimitResult{Limit: 3, RetryAfter: time.Second, ResetAfter: 3 * time.Second},
		},
		{
			func(c *Client) (any, error) {
				zero := 0
				return c.RateLimit(ctx, "api:1", RateLimitOptions{Limit: 3, Period: 3 * time.Second, Burst: 5, Cost: &zero})
			},
			`{"allowed":true,"limit":3,"remaining":5,"retryAfter":0,"resetAfter":0}`,
			`"rateLimit","args":["api:1",{"burst":5,"cost":0,"limit":3,"period":3000}]`,
			RateLimitResult{Allowed: true, Limit: 3, Remaining: 5},
		},
		{
			func(c *Client) (any, error) {
				return c.RateLimit(ctx, "api:1", RateLimitOptions{Limit: 3, Period: time.Second, Cost: new(int)})
			},
			`{"allowed":false,"limit":3,"remaining":3,"retryAfter":-1,"resetAfter":0}`,
			`"rateLimit","args":["api:1",{"cost":0,"limit":3,"period":1000}]`,
			RateLimitResult{Limit: 3, Remaining: 3, RetryAfter: -1},
		},
		{
			func(c *Client) (any, error) { return c.HGetAll(ctx, "h") },
			`{"$ssdb":"object","value":{"$ssdb":1,"b":{"$ssdb":"buffer","base64":"dg=="}}}`,
			`"hgetall","args":["h"]`,
			map[string]any{"$ssdb": 1.0, "b": []byte("v")},
		},
		{
			func(c *Client) (any, error) {
				return c.ZRevRangeByScoreWithScores(ctx, "z", ScoreRange{Min: "(1", Count: 2})
			},
			`[{"member":"a","score":2.5}]`,
			`"zrevrangebyscore","args":["z","+inf","(1",{"count":2,"withScores":true}]`,
			[]ScoredMember{{Member: "a", Score: 2.5}},
		},
		{
			func(c *Client) (any, error) {
				return c.Atomic(ctx, []Check{CheckExists("a", false)}, SetOp("a", []byte("v")), HIncrOp("h", "f", 2))
			},
			`{"ok":true,"results":[1,2]}`,
			`"atomic","args":[{"checks":[{"exists":false,"key":"a"}],"operations":[` +
				`{"key":"a","type":"set","value":{"$ssdb":"buffer","base64":"dg=="}},` +
				`{"by":2,"field":"f","key":"h","type":"hincrby"}]}]`,
			AtomicResult{OK: true, Results: []any{1.0, 2.0}},
		},
		{
			func(c *Client) (any, error) { return c.Atomic(ctx, nil) },
			`{"ok":false,"failedCheck":1,"results":[]}`,
			`"atomic","args":[{"checks":[],"operations":[]}]`,
			AtomicResult{FailedCheck: 1, Results: []any{}},
		},
		{
			func(c *Client) (any, error) { return c.BitField(ctx, "b", BitOperation{Operation: "SET", Offset: 3}) },
			`[1]`,
			`"bitfield","args":["b",[{"offset":3,"operation":"SET","value":0}]]`,
			[]int64{1},
		},
		{
			func(c *Client) (any, error) { return c.GeoAdd(ctx, "g", GeoMember{1.5, 2, "a"}) },
			`1`,
			`"geoadd","args":["g",[{"latitude":2,"longitude":1.5,"member":"a"}]]`,
			int64(1),
		},
		{
			func(c *Client) (any, error) { return c.XRead(ctx, map[string]string{"x": "0"}, 0) },
			`[{"key":"x","entries":[{"id":"1-1","fields":{"n":1}}]}]`,
			`"xread","args":[{"x":"0"},0]`,
			map[string][]StreamEntry{"x": {{ID: "1-1", Fields: map[string]any{"n": 1.0}}}},
		},
		{
			func(c *Client) (any, error) { return c.Scan(ctx, ScanOptions{Prefix: "a"}) },
			`{"cursor":null,"entries":[{"key":"a","value":"v"}]}`,
			`"scan","args":[{"prefix":"a"}]`,
			ScanResult{Entries: []Entry{{Key: "a", Value: "v"}}},
		},
		{
			func(c *Client) (any, error) { return c.GetAllKeysPage(ctx, KeyPageOptions{Limit: 1}) },
			`{"cursor":"s:a","entries":[{"key":"s:a","value":1,"expiresAt":5000}]}`,
			`"getAllKeysPage","args":[{"limit":1}]`,
			KeyPage{Cursor: "s:a", Entries: []KeyEntry{{Key: "s:a", Value: 1.0, ExpiresAt: time.UnixMilli(5000)}}},
		},
	}
	for _, test := range tests {
		server, db := newStub(t, result(test.answer))
		got, err := test.call(db)
		if err != nil {
			t.Errorf("%s: %v", test.sent, err)
			continue
		}
		if !reflect.DeepEqual(got, test.want) {
			t.Errorf("%s: got %#v, want %#v", test.sent, got, test.want)
		}
		if sent := server.requests()[0]; sent != `{"action":`+test.sent+`,"wire":2}` {
			t.Errorf("sent %s, want %s", sent, test.sent)
		}
	}
}

func TestMissingValues(t *testing.T) {
	ctx := context.Background()
	_, db := newStub(t, result(undefinedResult), result(`null`), result(undefinedResult), result(`-2`), result(undefinedResult))
	if _, err := db.Get(ctx, "k"); !errors.Is(err, ErrNotFound) {
		t.Errorf("Get of a missing key: %v", err)
	}
	if value, err := db.Get(ctx, "k"); value != nil || err != nil {
		t.Errorf("Get of a stored null: %v, %v", value, err)
	}
	if _, existed, err := db.GetSet(ctx, "k", 1); existed || err != nil {
		t.Errorf("GetSet of a missing key: %v, %v", existed, err)
	}
	if _, err := db.TTL(ctx, "k"); !errors.Is(err, ErrNotFound) {
		t.Errorf("TTL of a missing key: %v", err)
	}
	if err := db.Flush(ctx); err != nil {
		t.Errorf("Flush: %v", err)
	}
}

func TestScanIter(t *testing.T) {
	ctx := context.Background()
	server, db := newStub(t,
		result(`{"cursor":"0:YQ","keys":["a"]}`),
		result(`{"cursor":"1:YQ","keys":[]}`),
		result(`{"cursor":"0","keys":["b","c"]}`),
	)
	var keys []string
	it := db.ScanIter(ScanKeysOptions{Match: "*"})
	for it.Next(ctx) {
		keys = append(keys, it.Key())
	}
	if it.Err() != nil || !reflect.DeepEqual(keys, []string{"a", "b", "c"}) {
		t.Errorf("got %v, %v", keys, it.Err())
	}
	if sent := server.requests()[1]; !strings.Contains(sent, `"cursor":"0:YQ"`) {
		t.Errorf("the second request was %s", sent)
	}
}

func TestErrorAnswers(t *testing.T) {
	ctx := context.Background()
	_, db := newStub(t,
		answerStatus(http.StatusForbidden, "Forbidden: Client server not allowed"),
		answerStatus(http.StatusBadRequest, "RPC Error: ERR no such key"),
		answerStatus(http.StatusBadGateway, "bad gateway"),
		answerStatus(http.StatusOK, "<html>not a database</html>"),
	)
	if _, err := db.Get(ctx, "k"); !errors.Is(err, ErrAuthentication) {
		t.Errorf("status 403: %v", err)
	}
	var operation *OperationError
	if err := db.Rename(ctx, "a", "b"); !errors.As(err, &operation) {
		t.Errorf("status 400: %v", err)
	} else if operation.Action != "rename" || operation.Status != 400 || operation.Message != "ERR no such key" {
		t.Errorf("status 400: %+v", operation)
	}
	var connection *ConnectionError
	if _, err := db.Incr(ctx, "k"); !errors.As(err, &connection) || !connection.OutcomeUnknown {
		t.Errorf("status 502: %v", err)
	}
	if _, err := db.Get(ctx, "k"); err == nil {
		t.Error("a page that is not an answer was accepted")
	}
}

func TestReadIsRepeatedOnce(t *testing.T) {
	ctx := context.Background()
	server, db := newStub(t, result(`1`), drop, result(`"value"`))
	if _, err := db.Set(ctx, "k", "value"); err != nil {
		t.Fatal(err)
	}
	if value, err := db.Get(ctx, "k"); err != nil || value != "value" {
		t.Errorf("got %v, %v", value, err)
	}
	if count := len(server.requests()); count != 3 {
		t.Errorf("%d requests, want 3", count)
	}
}

func TestWriteIsNeverRepeated(t *testing.T) {
	ctx := context.Background()
	server, db := newStub(t, result(`1`), drop, result(`2`))
	if _, err := db.Incr(ctx, "k"); err != nil {
		t.Fatal(err)
	}
	var connection *ConnectionError
	if _, err := db.Incr(ctx, "k"); !errors.As(err, &connection) || !connection.OutcomeUnknown {
		t.Errorf("got %v, want an unknown outcome", err)
	}
	if count := len(server.requests()); count != 2 {
		t.Errorf("%d requests, want 2", count)
	}
}

func TestTimeout(t *testing.T) {
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		<-release
	}))
	defer server.Close()
	defer close(release) // before server.Close, which waits for the handlers
	db, err := New(server.URL, WithAPIKey("key"), WithTimeout(50*time.Millisecond))
	if err != nil {
		t.Fatal(err)
	}
	var connection *ConnectionError
	_, err = db.Set(context.Background(), "k", 1)
	if !errors.Is(err, context.DeadlineExceeded) || !errors.As(err, &connection) || !connection.OutcomeUnknown {
		t.Errorf("got %v", err)
	}
}

func TestConnectionRefused(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	url := server.URL
	server.Close()
	db, err := New(url, WithAPIKey("key"))
	if err != nil {
		t.Fatal(err)
	}
	var connection *ConnectionError
	if _, err := db.Set(context.Background(), "k", 1); !errors.As(err, &connection) || connection.OutcomeUnknown {
		t.Errorf("got %v", err)
	}
}
