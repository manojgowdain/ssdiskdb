package engine

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveDefaults(t *testing.T) {
	t.Setenv("SSDISKDB_ENGINE_ADMIN_ADDR", "")
	t.Setenv("SSDISKDB_ADMIN_PORT", "9123")
	t.Setenv("SSDISKDB_ENGINE_ADMIN_TOKEN_FILE", "")
	dir := t.TempDir()
	got, err := Resolve(Target{DataDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if got.Admin != "127.0.0.1:9123" || got.TokenFile != filepath.Join(dir, "admin.token") {
		t.Fatalf("got %+v", got)
	}
}

func TestResolveFindsServiceToken(t *testing.T) {
	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, "data"), 0o700); err != nil {
		t.Fatal(err)
	}
	token := filepath.Join(home, "data", "admin.token")
	if err := os.WriteFile(token, []byte("t\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SSDISKDB_ENGINE_ADMIN_TOKEN_FILE", "")
	t.Setenv("SSDISKDB_DATA_DIR", "")
	t.Setenv("SSDISKDB_SERVICE_HOME", home)
	got, err := Resolve(Target{})
	if err != nil || got.TokenFile != token {
		t.Fatalf("got %+v, %v", got, err)
	}
}

func TestOpenRefusesRemoteAdmin(t *testing.T) {
	token := filepath.Join(t.TempDir(), "admin.token")
	if err := os.WriteFile(token, []byte("t"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := Open(Target{Admin: "10.0.0.5:8973", TokenFile: token})
	if err == nil || !strings.Contains(err.Error(), "loopback") {
		t.Fatalf("err = %v", err)
	}
}

// The CLI carries a copy of the dashboard's generated admin client; they must not drift.
func TestGeneratedClientMatchesDashboard(t *testing.T) {
	for _, name := range []string{"admin.pb.go", "admin_grpc.pb.go"} {
		mine, err := os.ReadFile(filepath.Join("pb", name))
		if err != nil {
			t.Fatal(err)
		}
		theirs, err := os.ReadFile(filepath.Join("..", "..", "..", "dashboard", "internal", "engine", "pb", name))
		if err != nil {
			t.Skipf("dashboard copy not found: %v", err)
		}
		norm := func(b []byte) []byte { return bytes.ReplaceAll(b, []byte("\r\n"), []byte("\n")) }
		if !bytes.Equal(norm(mine), norm(theirs)) {
			t.Errorf("cli/internal/engine/pb/%s differs from dashboard/internal/engine/pb/%s: copy it again", name, name)
		}
	}
}
