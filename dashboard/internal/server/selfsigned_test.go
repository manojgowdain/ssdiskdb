package server

import (
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestSelfSignedTLS(t *testing.T) {
	dir := t.TempDir()
	fingerprint, err := EnsureSelfSignedTLS(dir, time.Now())
	if err != nil || len(fingerprint) != 95 {
		t.Fatalf("fingerprint %q, %v", fingerprint, err)
	}
	cert := filepath.Join(dir, tlsFolderName, "cert.pem")
	first, err := os.ReadFile(cert)
	if err != nil {
		t.Fatal(err)
	}
	// The next start keeps it.
	if again, err := EnsureSelfSignedTLS(dir, time.Now()); err != nil || again != "" {
		t.Fatalf("second start: %q, %v", again, err)
	}
	if second, _ := os.ReadFile(cert); string(second) != string(first) {
		t.Fatal("the certificate was replaced")
	}

	config, err := LoadDashboardTLS(dir)
	if err != nil || config == nil {
		t.Fatalf("LoadDashboardTLS: %v, %v", config, err)
	}
	srv := httptest.NewUnstartedServer(Handler())
	srv.TLS = config
	srv.StartTLS()
	defer srv.Close()
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(first)
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}}
	res, err := client.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	if body, _ := io.ReadAll(res.Body); res.StatusCode != 200 {
		t.Fatalf("%d %s", res.StatusCode, body)
	}
	if err := res.TLS.PeerCertificates[0].VerifyHostname("localhost"); err != nil {
		t.Fatal(err)
	}
	for _, address := range localAddresses() {
		if err := res.TLS.PeerCertificates[0].VerifyHostname(address); err != nil {
			t.Error(err)
		}
	}
}

func localAddresses() []string {
	var out []string
	addresses, _ := net.InterfaceAddrs()
	for _, address := range addresses {
		if network, ok := address.(*net.IPNet); ok && !network.IP.IsLinkLocalUnicast() {
			out = append(out, network.IP.String())
		}
	}
	return out
}

// A half-present pair is somebody's file: never overwrite it.
func TestSelfSignedKeepsExistingFiles(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, tlsFolderName), 0o700); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(dir, tlsFolderName, "key.pem")
	if err := os.WriteFile(key, []byte("mine"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := EnsureSelfSignedTLS(dir, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(key); string(got) != "mine" {
		t.Fatalf("key replaced: %q", got)
	}
}

func TestOpenWithoutTLS(t *testing.T) {
	for host, want := range map[string]bool{"127.0.0.1": false, "::1": false, "localhost": false, "0.0.0.0": true, "::": true, "": true, "192.168.1.5": true, "db.example.com": true} {
		if got := OpenWithoutTLS(host); got != want {
			t.Errorf("OpenWithoutTLS(%q) = %v", host, got)
		}
	}
}
