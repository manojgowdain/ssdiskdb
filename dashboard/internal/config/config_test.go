package config

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func env(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestDefaults(t *testing.T) {
	cfg, err := Load(nil, env(nil), &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr() != "127.0.0.1:8970" {
		t.Errorf("Addr = %q, want 127.0.0.1:8970", cfg.Addr())
	}
	if cfg.EngineAdminAddr != "127.0.0.1:8973" {
		t.Errorf("EngineAdminAddr = %q", cfg.EngineAdminAddr)
	}
	if !strings.HasSuffix(cfg.DataDir, filepath.Join(".ssdiskdb", "dashboard")) {
		t.Errorf("DataDir = %q, want …/.ssdiskdb/dashboard", cfg.DataDir)
	}
	if !strings.HasSuffix(cfg.EngineConfigDB, filepath.Join(".ssdiskdb", "data", "ssdiskdb-config.sqlite")) {
		t.Errorf("EngineConfigDB = %q", cfg.EngineConfigDB)
	}
	if cfg.EngineTokenFile != "" || cfg.ShutdownTimeout != 10*time.Second || cfg.ShowVersion {
		t.Errorf("unexpected defaults: %+v", cfg)
	}
}

func TestEnvironmentThenFlags(t *testing.T) {
	e := env(map[string]string{
		EnvHost:            "0.0.0.0",
		EnvPort:            "9000",
		EnvDataDir:         "/var/lib/dash",
		EnvEngineAdminAddr: "10.0.0.2:8972",
		EnvEngineTokenFile: "/etc/ssdiskdb/admin.token",
		EnvEngineConfigDB:  "/srv/ssdiskdb/data/ssdiskdb-config.sqlite",
		EnvSelfSigned:      "true",
	})
	cfg, err := Load(nil, e, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr() != "0.0.0.0:9000" || cfg.DataDir != "/var/lib/dash" ||
		cfg.EngineAdminAddr != "10.0.0.2:8972" || cfg.EngineTokenFile != "/etc/ssdiskdb/admin.token" ||
		cfg.EngineConfigDB != "/srv/ssdiskdb/data/ssdiskdb-config.sqlite" || !cfg.SelfSigned {
		t.Fatalf("environment not applied: %+v", cfg)
	}

	cfg, err = Load([]string{"--port", "9100", "--host", "::1", "--shutdown-timeout", "3s"}, e, &bytes.Buffer{})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Addr() != "[::1]:9100" || cfg.ShutdownTimeout != 3*time.Second {
		t.Fatalf("flags must win over the environment: %+v", cfg)
	}
	if cfg.DataDir != "/var/lib/dash" {
		t.Fatalf("environment lost for unset flags: %+v", cfg)
	}
}

func TestInvalid(t *testing.T) {
	cases := []struct {
		name string
		args []string
		env  map[string]string
	}{
		{"port too high", []string{"--port", "65536"}, nil},
		{"negative port", []string{"--port", "-1"}, nil},
		{"port env not a number", nil, map[string]string{EnvPort: "eighty"}},
		{"engine address without port", []string{"--engine-admin", "localhost"}, nil},
		{"empty data dir", []string{"--data-dir", ""}, nil},
		{"zero shutdown timeout", []string{"--shutdown-timeout", "0s"}, nil},
		{"positional argument", []string{"start"}, nil},
		{"unknown flag", []string{"--nope"}, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if _, err := Load(c.args, env(c.env), &bytes.Buffer{}); err == nil {
				t.Fatal("want an error")
			}
		})
	}
}
