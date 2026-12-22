package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/store"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type contractAdmin struct {
	pb.UnimplementedSSDiskDBAdminServer
	certPEM string
	keyPEM  string
}

func (c *contractAdmin) Info(context.Context, *pb.InfoRequest) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"storagePath":"/tmp/db","disk":{"usageBytes":10,"freeBytes":1000,"totalBytes":2000},"durability":"fsync","readOnly":false,"uptimeMs":1234,"cache":{"enabled":true,"policy":"lru","admission":"always","entries":1,"bytes":16,"maxEntries":100,"maxBytes":null,"evictions":0,"negativeEntries":0},"leveldb":{"approximateMemoryUsage":1024,"filesPerLevel":[1]},"backups":{"directory":"/tmp/backups"}}`}, nil
}
func (c *contractAdmin) Health(context.Context, *pb.Empty) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"status":"ok","checks":{"storage":{"ok":true},"disk":{"ok":true,"minFreeBytes":0},"ttl":{"ok":true},"writable":{"ok":true}}}`}, nil
}
func (c *contractAdmin) Usage(context.Context, *pb.UsageRequest) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"exact":true,"keys":1,"records":1,"logicalBytes":10,"indexBytes":0,"types":{},"namespaces":{},"largest":[],"expiry":{"withinHour":0,"withinDay":0,"withinWeek":0,"later":0,"never":1},"disk":{"totalBytes":10,"dataBytes":10,"logBytes":0,"configBytes":0,"otherBytes":0}}`}, nil
}
func (c *contractAdmin) Stats(context.Context, *pb.Empty) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"reads":1,"writes":2,"hits":1,"misses":0,"rateLimits":{"checks":0,"refused":0},"performance":{"sampledAtMs":1000,"process":{"id":1},"latencyHistogram":{"upperBoundsMs":[1],"counts":[1]}}}`}, nil
}
func (c *contractAdmin) CheckIntegrity(context.Context, *pb.CheckIntegrityRequest) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"ok":true,"scannedKeys":1}`}, nil
}
func (c *contractAdmin) Compact(context.Context, *pb.Empty) (*pb.Empty, error) {
	return &pb.Empty{}, nil
}
func (c *contractAdmin) SetReadOnly(context.Context, *pb.SetReadOnlyRequest) (*pb.Empty, error) {
	return &pb.Empty{}, nil
}
func (c *contractAdmin) CacheInvalidate(context.Context, *pb.CachePrefixRequest) (*pb.Count, error) {
	return &pb.Count{Count: 1}, nil
}
func (c *contractAdmin) KeysPage(context.Context, *pb.KeysPageRequest) (*pb.KeysPageResponse, error) {
	return &pb.KeysPageResponse{
		Entries: []*pb.KeyEntry{
			{Key: "s:hello", ValueJson: `"world"`},
		},
		LastPage: true,
	}, nil
}
func (c *contractAdmin) CallUnscoped(_ context.Context, req *pb.CallUnscopedRequest) (*pb.CallResult, error) {
	if req.Method == "ttl" {
		return &pb.CallResult{ResultJson: `60000`}, nil
	}
	if req.Method == "expire" {
		return &pb.CallResult{ResultJson: `true`}, nil
	}
	return &pb.CallResult{ResultJson: `1`}, nil
}
func (c *contractAdmin) Flush(context.Context, *pb.ConfirmRequest) (*pb.Empty, error) {
	return &pb.Empty{}, nil
}
func (c *contractAdmin) Catalog(context.Context, *pb.Empty) (*pb.CatalogResponse, error) {
	return &pb.CatalogResponse{Operations: []*pb.Operation{
		{Name: "dbsize", Category: "General", ReadOnly: true, DashboardVisible: true, ExampleArgsJson: "[]"},
	}}, nil
}
func (c *contractAdmin) ManageBackups(_ context.Context, req *pb.ManageBackupsRequest) (*pb.JsonReport, error) {
	if req.Action == "list" {
		return &pb.JsonReport{Json: `{"directory":"/tmp/backups","backups":[],"schedule":{"enabled":false,"intervalMinutes":60,"keep":7,"upload":false,"encrypted":false}}`}, nil
	}
	return &pb.JsonReport{Json: `{"name":"b1.ssdbak"}`}, nil
}
func (c *contractAdmin) DownloadBackup(_ *pb.BackupFileRequest, stream grpc.ServerStreamingServer[pb.FileChunk]) error {
	return stream.Send(&pb.FileChunk{Data: []byte("backup-bytes")})
}
func (c *contractAdmin) UploadBackup(stream grpc.ClientStreamingServer[pb.UploadChunk, pb.Empty]) error {
	first, err := stream.Recv()
	if err != nil {
		return err
	}
	if first.Name == "" {
		return status.Error(codes.InvalidArgument, "missing name")
	}
	for {
		_, err := stream.Recv()
		if err == io.EOF {
			return stream.SendAndClose(&pb.Empty{})
		}
		if err != nil {
			return err
		}
	}
}
func (c *contractAdmin) ListServers(context.Context, *pb.Empty) (*pb.ServerList, error) {
	return &pb.ServerList{Servers: []*pb.Server{
		{Address: "app-1", ApiKey: "ssdb_0123456789abcdef0123456789abcdef", Status: "allowed", RegisteredAtMs: 1000},
	}}, nil
}
func (c *contractAdmin) UpsertServer(_ context.Context, req *pb.UpsertServerRequest) (*pb.Server, error) {
	return &pb.Server{Address: req.Address, ApiKey: "ssdb_generated", Status: "allowed"}, nil
}
func (c *contractAdmin) RemoveServer(context.Context, *pb.ServerAddress) (*pb.Removed, error) {
	return &pb.Removed{Removed: true}, nil
}
func (c *contractAdmin) ToggleServerBlocked(context.Context, *pb.ServerAddress) (*pb.Server, error) {
	return &pb.Server{Address: "app-1", Status: "blocked"}, nil
}
func (c *contractAdmin) ReissueServerKey(context.Context, *pb.ServerAddress) (*pb.Server, error) {
	return &pb.Server{Address: "app-1", ApiKey: "ssdb_newkey"}, nil
}
func (c *contractAdmin) ClientActivity(context.Context, *pb.Empty) (*pb.ClientActivityResponse, error) {
	return &pb.ClientActivityResponse{Clients: []*pb.ClientSeen{}}, nil
}
func (c *contractAdmin) RateLimitActivity(context.Context, *pb.TopRequest) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: `{"checks":0,"refused":0,"topRefused":[]}`}, nil
}
func (c *contractAdmin) PubSubChannels(context.Context, *pb.PatternRequest) (*pb.ChannelList, error) {
	return &pb.ChannelList{Channels: []string{"news"}, Counts: []*pb.ChannelSubscribers{{Channel: "news", Subscribers: 1}}}, nil
}
func (c *contractAdmin) Publish(context.Context, *pb.PublishRequest) (*pb.Count, error) {
	return &pb.Count{Count: 1}, nil
}
func (c *contractAdmin) GetListeners(context.Context, *pb.Empty) (*pb.Listeners, error) {
	return &pb.Listeners{
		Http: &pb.HttpListener{Port: 8971, Host: "127.0.0.1", Tls: false},
		Grpc: &pb.GrpcListener{Port: 8972, Tls: false},
		Resp: &pb.RespListener{Port: 6379, Host: "127.0.0.1", Tls: false, Password: true},
	}, nil
}
func (c *contractAdmin) SetTlsCertificate(_ context.Context, req *pb.TlsCertificate) (*pb.Empty, error) {
	c.certPEM = req.CertPem
	c.keyPEM = req.KeyPem
	return &pb.Empty{}, nil
}
func (c *contractAdmin) ClearTlsCertificate(context.Context, *pb.Empty) (*pb.Empty, error) {
	c.certPEM = ""
	c.keyPEM = ""
	return &pb.Empty{}, nil
}

type uiRoutesManifest struct {
	Routes []struct {
		Method  string   `json:"method"`
		Path    string   `json:"path"`
		Sources []string `json:"sources"`
	} `json:"routes"`
}

func TestUIContractRoutesAgainstGo(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "ui-routes.json"))
	if err != nil {
		t.Fatalf("read testdata/ui-routes.json (run node dashboard/scripts/extract-routes.mjs): %v", err)
	}
	var manifest uiRoutesManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		t.Fatal(err)
	}
	if len(manifest.Routes) == 0 {
		t.Fatal("ui-routes.json contains no routes")
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	gs := grpc.NewServer()
	pb.RegisterSSDiskDBAdminServer(gs, &contractAdmin{})
	go func() { _ = gs.Serve(ln) }()
	t.Cleanup(gs.Stop)

	tokenFile := filepath.Join(t.TempDir(), "admin.token")
	if err := os.WriteFile(tokenFile, []byte("contract-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	client, err := engine.Open(ln.Addr().String(), tokenFile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })

	st, err := store.Open(context.Background(), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	var out bytes.Buffer
	handler, err := NewHandler(context.Background(), st, &out, client)
	if err != nil {
		t.Fatal(err)
	}
	setupToken := strings.TrimSpace(strings.TrimPrefix(out.String(), "Dashboard setup token:"))

	call := func(method, target string, body []byte, cookie *http.Cookie, contentType string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, target, bytes.NewReader(body))
		req.RemoteAddr = "127.0.0.1:12345"
		if contentType != "" {
			req.Header.Set("Content-Type", contentType)
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		return w
	}

	// Setup creates the admin account and returns a session cookie.
	setupBody, _ := json.Marshal(map[string]string{
		"token":    setupToken,
		"username": "owner",
		"password": "contract-test-password",
	})
	setupRes := call("POST", "/api/setup", setupBody, nil, "application/json")
	if setupRes.Code != 200 {
		t.Fatalf("POST /api/setup failed: %d %s", setupRes.Code, setupRes.Body.String())
	}
	var adminCookie *http.Cookie
	for _, c := range setupRes.Result().Cookies() {
		if c.Name == "session" {
			adminCookie = c
		}
	}
	if adminCookie == nil {
		t.Fatal("POST /api/setup did not return a session cookie")
	}

	// Request specs keyed by "METHOD /path" cover every UI test route plus additional routes.
	type spec struct {
		target      string
		body        string
		contentType string
		wantStatus  int
		public      bool
		checkJSON   func(t *testing.T, body []byte)
	}
	cert, key := generateTestCert(t, []string{"db.example.com"}, nil, time.Now().Add(-time.Hour), time.Now().Add(24*time.Hour))
	tlsBody, _ := json.Marshal(map[string]string{"cert": cert, "key": key})

	specs := map[string]spec{
		"GET /api/session": {target: "/api/session", wantStatus: 200, public: true, checkJSON: func(t *testing.T, b []byte) {
			var s map[string]any
			if json.Unmarshal(b, &s) != nil || s["authenticated"] != true || s["role"] != "admin" {
				t.Errorf("unexpected session payload: %s", b)
			}
		}},
		"POST /api/setup": {target: "/api/setup", body: string(setupBody), contentType: "application/json", wantStatus: 409, public: true},
		"POST /api/login": {target: "/api/login", body: `{"type":"local","username":"owner","password":"contract-test-password"}`, contentType: "application/json", wantStatus: 200, public: true},
		"GET /api/stats": {target: "/api/stats", wantStatus: 200, checkJSON: func(t *testing.T, b []byte) {
			var s map[string]any
			if json.Unmarshal(b, &s) != nil || s["reads"] == nil {
				t.Errorf("unexpected stats payload: %s", b)
			}
		}},
		"GET /api/overview": {target: "/api/overview", wantStatus: 200, checkJSON: func(t *testing.T, b []byte) {
			var o map[string]any
			if json.Unmarshal(b, &o) != nil || o["total"] == nil || o["types"] == nil {
				t.Errorf("unexpected overview payload: %s", b)
			}
		}},
		"GET /api/keys": {target: "/api/keys?page=1&limit=50", wantStatus: 200, checkJSON: func(t *testing.T, b []byte) {
			var p map[string]any
			if json.Unmarshal(b, &p) != nil || p["entries"] == nil {
				t.Errorf("unexpected keys payload: %s", b)
			}
		}},
		"POST /api/keys":                 {target: "/api/keys", body: `{"type":"string","key":"k","value":"v"}`, contentType: "application/json", wantStatus: 200},
		"DELETE /api/keys":               {target: "/api/keys", body: `{"key":"s:k"}`, contentType: "application/json", wantStatus: 200},
		"POST /api/keys/ttl":             {target: "/api/keys/ttl", body: `{"key":"s:k","ttl":60000}`, contentType: "application/json", wantStatus: 200},
		"POST /api/flush":                {target: "/api/flush", wantStatus: 200},
		"GET /api/operations":            {target: "/api/operations", wantStatus: 200},
		"POST /api/operations":           {target: "/api/operations", body: `{"method":"dbsize","args":[],"confirmed":true}`, contentType: "application/json", wantStatus: 200},
		"GET /api/ratelimits":            {target: "/api/ratelimits", wantStatus: 200},
		"GET /api/storage":               {target: "/api/storage", wantStatus: 200},
		"POST /api/maintenance":          {target: "/api/maintenance", body: `{"action":"check"}`, contentType: "application/json", wantStatus: 200},
		"GET /api/backups":               {target: "/api/backups", wantStatus: 200},
		"POST /api/backups":              {target: "/api/backups", body: `{"action":"create"}`, contentType: "application/json", wantStatus: 200},
		"POST /api/backups/file":         {target: "/api/backups/file?name=test.ssdbak", body: "backup-bytes", contentType: "application/octet-stream", wantStatus: 200},
		"GET /api/backups/file":          {target: "/api/backups/file?name=test.ssdbak&place=local", wantStatus: 200},
		"GET /api/servers":               {target: "/api/servers", wantStatus: 200},
		"POST /api/servers":              {target: "/api/servers", body: `{"address":"app-2"}`, contentType: "application/json", wantStatus: 200},
		"DELETE /api/servers":            {target: "/api/servers", body: `{"address":"app-2"}`, contentType: "application/json", wantStatus: 200},
		"POST /api/servers/toggle-block": {target: "/api/servers/toggle-block", body: `{"address":"app-1"}`, contentType: "application/json", wantStatus: 200},
		"POST /api/servers/reissue-key":  {target: "/api/servers/reissue-key", body: `{"address":"app-1"}`, contentType: "application/json", wantStatus: 200},
		"POST /api/servers/scopes":       {target: "/api/servers/scopes", body: `{"address":"app-1","scopes":{"permissions":["read"]}}`, contentType: "application/json", wantStatus: 200},
		"GET /api/pubsub/channels":       {target: "/api/pubsub/channels", wantStatus: 200},
		"POST /api/pubsub/publish":       {target: "/api/pubsub/publish", body: `{"channel":"news","message":"hi"}`, contentType: "application/json", wantStatus: 200},
		"GET /api/audit":                 {target: "/api/audit?limit=5", wantStatus: 200},
		"GET /api/connection":            {target: "/api/connection", wantStatus: 200},
		"PUT /api/connection":            {target: "/api/connection", body: `{"domain":"db.example.com","https":"server"}`, contentType: "application/json", wantStatus: 200},
		"POST /api/connection/tls":       {target: "/api/connection/tls", body: string(tlsBody), contentType: "application/json", wantStatus: 200},
		"DELETE /api/connection/tls":     {target: "/api/connection/tls", wantStatus: 200},
	}

	// Verify EVERY route referenced in UI tests has a matching Go contract spec and passes.
	for _, r := range manifest.Routes {
		key := r.Method + " " + r.Path
		sp, ok := specs[key]
		if !ok {
			t.Errorf("UI test route %q (from %v) has no Go contract test spec", key, r.Sources)
			continue
		}
		if !sp.public {
			unauth := call(r.Method, sp.target, []byte(sp.body), nil, sp.contentType)
			if unauth.Code != http.StatusUnauthorized {
				t.Errorf("%s without cookie: got %d, want 401", key, unauth.Code)
			}
		}
		res := call(r.Method, sp.target, []byte(sp.body), adminCookie, sp.contentType)
		if res.Code != sp.wantStatus {
			t.Errorf("%s: got %d, want %d (body=%s)", key, res.Code, sp.wantStatus, res.Body.String())
			continue
		}
		if sp.checkJSON != nil {
			sp.checkJSON(t, res.Body.Bytes())
		}
	}

	// Also exercise the additional routes not directly mocked in the unit tests above.
	for _, key := range []string{
		"GET /api/backups/file",
		"POST /api/servers",
		"DELETE /api/servers",
		"POST /api/servers/toggle-block",
		"POST /api/servers/reissue-key",
		"POST /api/servers/scopes",
		"PUT /api/connection",
		"POST /api/connection/tls",
		"DELETE /api/connection/tls",
	} {
		sp := specs[key]
		method, _, _ := strings.Cut(key, " ")
		res := call(method, sp.target, []byte(sp.body), adminCookie, sp.contentType)
		if res.Code != sp.wantStatus {
			t.Errorf("%s: got %d, want %d (body=%s)", key, res.Code, sp.wantStatus, res.Body.String())
		}
	}
}
