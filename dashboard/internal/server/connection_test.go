package server

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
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
)

type fakeConnectionAdmin struct {
	pb.UnimplementedSSDiskDBAdminServer
	listeners *pb.Listeners
	certPEM   string
	keyPEM    string
	cleared   int
}

func (f *fakeConnectionAdmin) GetListeners(context.Context, *pb.Empty) (*pb.Listeners, error) {
	return f.listeners, nil
}

func (f *fakeConnectionAdmin) SetTlsCertificate(_ context.Context, req *pb.TlsCertificate) (*pb.Empty, error) {
	f.certPEM = req.CertPem
	f.keyPEM = req.KeyPem
	return &pb.Empty{}, nil
}

func (f *fakeConnectionAdmin) ClearTlsCertificate(context.Context, *pb.Empty) (*pb.Empty, error) {
	f.certPEM = ""
	f.keyPEM = ""
	f.cleared++
	return &pb.Empty{}, nil
}

func generateTestCert(t *testing.T, dnsNames []string, ips []net.IP, validFrom, validTo time.Time) (string, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "test.example.com"},
		NotBefore:    validFrom,
		NotAfter:     validTo,
		DNSNames:     dnsNames,
		IPAddresses:  ips,
		KeyUsage:     x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	return string(certPEM), string(keyPEM)
}

func startFakeConnectionEngine(t *testing.T, fake *fakeConnectionAdmin) *engine.Client {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := grpc.NewServer()
	pb.RegisterSSDiskDBAdminServer(srv, fake)
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(srv.Stop)

	tokenFile := filepath.Join(t.TempDir(), "admin.token")
	if err := os.WriteFile(tokenFile, []byte("test-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	client, err := engine.Open(ln.Addr().String(), tokenFile)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	return client
}

func newTestConnectionAPI(t *testing.T, fake *fakeConnectionAdmin) (*authAPI, string) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	now := time.Date(2026, 12, 21, 12, 0, 0, 0, time.UTC)
	return &authAPI{
		store:   st,
		engine:  startFakeConnectionEngine(t, fake),
		remotes: map[string]*remoteSession{},
		now:     func() time.Time { return now },
	}, dir
}

func TestCertificateCovers(t *testing.T) {
	cases := []struct {
		names []string
		host  string
		want  bool
	}{
		{[]string{"db.example.com"}, "DB.EXAMPLE.COM", true},
		{[]string{"*.example.com"}, "db.example.com", true},
		{[]string{"*.example.com"}, "a.b.example.com", false},
		{[]string{"*.example.com"}, "example.com", false},
		{[]string{"127.0.0.1"}, "127.0.0.1", true},
		{[]string{"db.example.com"}, "other.example.com", false},
	}
	for _, tc := range cases {
		if got := certificateCovers(tc.names, tc.host); got != tc.want {
			t.Errorf("certificateCovers(%v, %q) = %v, want %v", tc.names, tc.host, got, tc.want)
		}
	}
}

func TestConnectionSettingsAndRoles(t *testing.T) {
	fake := &fakeConnectionAdmin{
		listeners: &pb.Listeners{
			Http: &pb.HttpListener{Port: 8971, Host: "127.0.0.1", Tls: false},
			Grpc: &pb.GrpcListener{Port: 8972, Tls: false},
			Resp: &pb.RespListener{Port: 6379, Host: "127.0.0.1", Tls: false, Password: true},
		},
	}
	a, _ := newTestConnectionAPI(t, fake)

	// GET as junior: canEdit is false, listeners mapped from engine.
	w := httptest.NewRecorder()
	a.connection(w, httptest.NewRequest("GET", "/api/connection", nil), identity{name: "jr", role: "junior"})
	if w.Code != 200 {
		t.Fatalf("GET status %d: %s", w.Code, w.Body.String())
	}
	var info connectionInfo
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.CanEdit || info.Settings.HTTPS != "none" || info.Listeners.Dashboard == nil || info.Listeners.Dashboard.Port != 8971 || info.Listeners.GRPC.Port != 8972 || info.Listeners.Resp.Port != 6379 {
		t.Fatalf("unexpected info: %+v", info)
	}

	// PUT validates and normalizes pasted URLs, saves to SQLite.
	body := `{"domain":"https://DB.Example.com:8443/path/","https":"proxy","publicPort":443,"redisHost":"redis.example.com","redisPort":"6380","grpcHost":"grpc.example.com"}`
	w = httptest.NewRecorder()
	a.connection(w, httptest.NewRequest("PUT", "/api/connection", strings.NewReader(body)), identity{name: "admin", role: "admin"})
	if w.Code != 200 {
		t.Fatalf("PUT status %d: %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.Settings.Domain != "db.example.com" || info.Settings.HTTPS != "proxy" || info.Settings.PublicPort != 443 || info.Settings.RedisPort != 6380 || info.Settings.GRPCHost != "grpc.example.com" || !info.CanEdit {
		t.Fatalf("unexpected saved settings: %+v", info.Settings)
	}

	// Invalid inputs rejected with 400.
	for _, bad := range []string{
		`{"https":"invalid"}`,
		`{"https":"none","domain":"not a domain"}`,
		`{"https":"none","publicPort":70000}`,
		`{"https":"none","redisPort":0}`,
		`{"https":"none","publicPort":12.5}`,
	} {
		w = httptest.NewRecorder()
		a.connection(w, httptest.NewRequest("PUT", "/api/connection", strings.NewReader(bad)), identity{name: "admin", role: "admin"})
		if w.Code != 400 {
			t.Errorf("bad body %s: got %d, want 400", bad, w.Code)
		}
	}
}

func TestConnectionTLSUploadAndRemove(t *testing.T) {
	fake := &fakeConnectionAdmin{
		listeners: &pb.Listeners{
			Http: &pb.HttpListener{Port: 8971, Host: "127.0.0.1", Tls: false},
			Grpc: &pb.GrpcListener{Port: 8972, Tls: false},
		},
	}
	a, dir := newTestConnectionAPI(t, fake)
	now := a.now()
	certA, keyA := generateTestCert(t, []string{"*.example.com"}, []net.IP{net.ParseIP("127.0.0.1")}, now.Add(-time.Hour), now.Add(24*time.Hour))
	_, keyB := generateTestCert(t, []string{"other.example.com"}, nil, now.Add(-time.Hour), now.Add(24*time.Hour))

	// Save domain so coversDomain is computed.
	w := httptest.NewRecorder()
	a.connection(w, httptest.NewRequest("PUT", "/api/connection", strings.NewReader(`{"domain":"db.example.com","https":"server"}`)), identity{name: "admin", role: "admin"})
	if w.Code != 200 {
		t.Fatalf("PUT domain failed: %d %s", w.Code, w.Body.String())
	}

	// Refuse non-loopback plaintext HTTP upload.
	payload, _ := json.Marshal(map[string]string{"cert": certA, "key": keyA})
	req := httptest.NewRequest("POST", "/api/connection/tls", bytes.NewReader(payload))
	req.RemoteAddr = "203.0.113.10:5555"
	w = httptest.NewRecorder()
	a.connection(w, req, identity{name: "admin", role: "admin"})
	if w.Code != 400 || fake.certPEM != "" {
		t.Fatalf("expected non-loopback refusal, got %d: %s", w.Code, w.Body.String())
	}

	// Refuse encrypted key and mismatched key.
	for _, pair := range []map[string]string{
		{"cert": "not pem", "key": keyA},
		{"cert": certA, "key": "-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----"},
		{"cert": certA, "key": keyB},
	} {
		b, _ := json.Marshal(pair)
		r := httptest.NewRequest("POST", "/api/connection/tls", bytes.NewReader(b))
		r.RemoteAddr = "127.0.0.1:1234"
		w = httptest.NewRecorder()
		a.connection(w, r, identity{name: "admin", role: "admin"})
		if w.Code != 400 || fake.certPEM != "" {
			t.Errorf("invalid pair accepted or reached engine: status=%d body=%s", w.Code, w.Body.String())
		}
	}

	// Valid upload saves to engine and dashboard tls/.
	req = httptest.NewRequest("POST", "/api/connection/tls", bytes.NewReader(payload))
	req.RemoteAddr = "127.0.0.1:1234"
	w = httptest.NewRecorder()
	a.connection(w, req, identity{name: "admin", role: "admin"})
	if w.Code != 200 {
		t.Fatalf("POST tls failed: %d %s", w.Code, w.Body.String())
	}
	var info connectionInfo
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if info.Applied != "restart" || info.TLS.Uploaded == nil || !info.TLS.RestartNeeded || info.TLS.CoversDomain == nil || !*info.TLS.CoversDomain || !info.TLS.Uploaded.SelfSigned || info.TLS.Uploaded.Expired {
		t.Fatalf("unexpected upload info: %+v", info)
	}
	if fake.certPEM != certA || fake.keyPEM != keyA {
		t.Fatal("engine did not receive uploaded cert/key")
	}
	cfg, err := LoadDashboardTLS(dir)
	if err != nil || cfg == nil || len(cfg.Certificates) != 1 {
		t.Fatalf("LoadDashboardTLS failed: cfg=%v err=%v", cfg, err)
	}

	// DELETE clears engine and dashboard tls/.
	req = httptest.NewRequest("DELETE", "/api/connection/tls", nil)
	w = httptest.NewRecorder()
	a.connection(w, req, identity{name: "admin", role: "admin"})
	if w.Code != 200 {
		t.Fatalf("DELETE tls failed: %d %s", w.Code, w.Body.String())
	}
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		t.Fatal(err)
	}
	if fake.cleared != 1 || info.TLS.Uploaded != nil || info.TLS.RestartNeeded {
		t.Fatalf("unexpected info after delete: cleared=%d info=%+v", fake.cleared, info)
	}
	if _, err := os.Stat(filepath.Join(dir, "tls", "cert.pem")); !os.IsNotExist(err) {
		t.Fatal("dashboard cert.pem still exists after DELETE")
	}
}

func TestRemoteSessionCannotAccessConnection(t *testing.T) {
	a := &authAPI{
		now: time.Now,
		remotes: map[string]*remoteSession{
			tokenHash("remote-conn-token"): {name: "test", expires: time.Now().Add(time.Hour)},
		},
	}
	for _, route := range []struct{ method, path string }{
		{"GET", "/api/connection"},
		{"PUT", "/api/connection"},
		{"POST", "/api/connection/tls"},
		{"DELETE", "/api/connection/tls"},
	} {
		r := httptest.NewRequest(route.method, route.path, nil)
		r.AddCookie(&http.Cookie{Name: "session", Value: "remote-conn-token"})
		w := httptest.NewRecorder()
		a.dataRoute(w, r)
		if w.Code != http.StatusNotImplemented {
			t.Errorf("%s %s: got %d, want 501", route.method, route.path, w.Code)
		}
	}
}
