package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrintsHelpByDefault(t *testing.T) {
	old := os.Args
	os.Args = []string{"ssdiskdb"}
	defer func() { os.Args = old }()
	var out bytes.Buffer
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), "Usage:") {
		t.Fatalf("help output = %q", out.String())
	}
}

func TestVersionIncludesComponents(t *testing.T) {
	old := os.Args
	os.Args = []string{"ssdiskdb", "version"}
	defer func() { os.Args = old }()
	var out bytes.Buffer
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"ssdiskdb 1.0.0-dev", "server", "dashboard"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("output = %q, missing %q", out.String(), want)
		}
	}
}

func TestServiceCommandsAvailable(t *testing.T) {
	old := os.Args
	defer func() { os.Args = old }()
	var out bytes.Buffer
	os.Args = []string{"ssdiskdb", "--help"}
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	if count := strings.Count(out.String(), "\n  service "); count != 1 {
		t.Fatalf("expected one service command, got %d", count)
	}
	out.Reset()
	os.Args = []string{"ssdiskdb", "service", "--help"}
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"install", "uninstall", "start", "stop", "status", "logs"} {
		if !strings.Contains(out.String(), "\n  "+action+" ") {
			t.Errorf("service help missing %s", action)
		}
	}
}

func TestConfigSetAndGet(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.toml")
	old := os.Args
	defer func() { os.Args = old }()
	os.Args = []string{"ssdiskdb", "config", "--path", path, "set", "host=127.0.0.1"}
	var out bytes.Buffer
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	os.Args = []string{"ssdiskdb", "config", "--path", path, "get"}
	out.Reset()
	if err := run(&out); err != nil {
		t.Fatal(err)
	}
	if got := out.String(); got != "host=127.0.0.1\n" {
		t.Fatalf("config = %q", got)
	}
}
