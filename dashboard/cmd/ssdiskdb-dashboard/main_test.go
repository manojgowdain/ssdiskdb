package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func noEnv(string) string { return "" }

func TestVersionFlag(t *testing.T) {
	var out bytes.Buffer
	if err := run(context.Background(), []string{"--version"}, noEnv, &out, &bytes.Buffer{}, nil); err != nil {
		t.Fatal(err)
	}
	if got, want := out.String(), "ssdiskdb-dashboard 1.0.0-dev\n"; got != want {
		t.Fatalf("output = %q, want %q", got, want)
	}
}

// TestStartHealthStop starts the real program on a free port, checks
// /healthz, then cancels the context as a stop signal would.
func TestStartHealthStop(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	dataDir := t.TempDir()
	ready := make(chan string, 1)
	done := make(chan error, 1)
	var logs bytes.Buffer
	go func() {
		done <- run(ctx, []string{"--port", "0", "--data-dir", dataDir, "--engine-config-db", filepath.Join(t.TempDir(), "none.sqlite")}, noEnv, &bytes.Buffer{}, &logs, ready)
	}()

	var addr string
	select {
	case addr = <-ready:
	case err := <-done:
		t.Fatalf("run returned before listening: %v", err)
	case <-time.After(10 * time.Second):
		t.Fatal("dashboard did not start")
	}

	res, err := http.Get("http://" + addr + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	var body map[string]string
	err = json.NewDecoder(res.Body).Decode(&body)
	_ = res.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != http.StatusOK || body["status"] != "ok" {
		t.Fatalf("healthz = %d %v", res.StatusCode, body)
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("run after stop = %v, want nil", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("dashboard did not stop")
	}
	if _, err := http.Get("http://" + addr + "/healthz"); err == nil {
		t.Fatal("still serving after stop")
	}
	if _, err := os.Stat(filepath.Join(dataDir, "dashboard.sqlite")); err != nil {
		t.Fatalf("dashboard.sqlite not created: %v", err)
	}
}

func TestBadFlagFails(t *testing.T) {
	err := run(context.Background(), []string{"--port", "70000"}, noEnv, &bytes.Buffer{}, &bytes.Buffer{}, nil)
	if err == nil {
		t.Fatal("want an error for port 70000")
	}
}
