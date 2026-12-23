// Package config reads the dashboard's settings from flags and environment
// variables. Flags win over the environment, the environment over defaults.
package config

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

// Defaults (plan section J-2: the dashboard listens on 8970, on the same
// machine as the engine, whose private admin listener is on 8973).
const (
	DefaultHost            = "127.0.0.1"
	DefaultPort            = 8970
	DefaultEngineAdminAddr = "127.0.0.1:8973"
	DefaultShutdownTimeout = 10 * time.Second
)

// Environment variables, one per flag.
const (
	EnvHost            = "SSDISKDB_DASHBOARD_HOST"
	EnvPort            = "SSDISKDB_DASHBOARD_PORT"
	EnvDataDir         = "SSDISKDB_DASHBOARD_DATA_DIR"
	EnvEngineAdminAddr = "SSDISKDB_ENGINE_ADMIN_ADDR"
	EnvEngineTokenFile = "SSDISKDB_ENGINE_ADMIN_TOKEN_FILE"
	EnvEngineConfigDB  = "SSDISKDB_ENGINE_CONFIG_DB"
	EnvSelfSigned      = "SSDISKDB_DASHBOARD_TLS_SELF_SIGNED"
)

// Config is everything the dashboard needs to start.
type Config struct {
	// Host and Port are where the dashboard listens.
	Host string
	Port int
	// DataDir holds dashboard.sqlite (step 7.2).
	DataDir string
	// EngineAdminAddr is the engine's admin API (host:port).
	EngineAdminAddr string
	// EngineTokenFile is the file with the engine admin token. The token
	// itself is never a flag or an environment variable, so it does not
	// show up in process lists.
	EngineTokenFile string
	// EngineConfigDB is the engine's ssdiskdb-config.sqlite. The first start
	// imports accounts from it (read-only) when dashboard.sqlite is missing.
	EngineConfigDB string
	// SelfSigned makes a certificate on the first start when there is none,
	// so the dashboard serves HTTPS.
	SelfSigned bool
	// ShutdownTimeout bounds how long in-flight requests may take after a
	// stop signal.
	ShutdownTimeout time.Duration
	// ShowVersion asks main to print the version and exit.
	ShowVersion bool
}

// Addr is the listen address, host:port.
func (c Config) Addr() string {
	return net.JoinHostPort(c.Host, strconv.Itoa(c.Port))
}

// DefaultDataDir is ~/.ssdiskdb/dashboard, next to the engine's default
// ~/.ssdiskdb/data (step 9.2).
func DefaultDataDir() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(".ssdiskdb", "dashboard")
	}
	return filepath.Join(home, ".ssdiskdb", "dashboard")
}

// DefaultEngineConfigDB is the engine's SQLite file in its default data
// folder, ~/.ssdiskdb/data (step 9.2).
func DefaultEngineConfigDB() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(".ssdiskdb", "data", "ssdiskdb-config.sqlite")
	}
	return filepath.Join(home, ".ssdiskdb", "data", "ssdiskdb-config.sqlite")
}

// Load parses args (without the program name). getenv is os.Getenv in
// main and a map lookup in tests. Help and errors go to stderr.
func Load(args []string, getenv func(string) string, stderr io.Writer) (Config, error) {
	cfg := Config{
		Host:            DefaultHost,
		Port:            DefaultPort,
		DataDir:         DefaultDataDir(),
		EngineAdminAddr: DefaultEngineAdminAddr,
		EngineConfigDB:  DefaultEngineConfigDB(),
		ShutdownTimeout: DefaultShutdownTimeout,
	}
	if v := getenv(EnvHost); v != "" {
		cfg.Host = v
	}
	if v := getenv(EnvPort); v != "" {
		port, err := parsePort(v)
		if err != nil {
			return Config{}, fmt.Errorf("%s: %w", EnvPort, err)
		}
		cfg.Port = port
	}
	if v := getenv(EnvDataDir); v != "" {
		cfg.DataDir = v
	}
	if v := getenv(EnvEngineAdminAddr); v != "" {
		cfg.EngineAdminAddr = v
	}
	if v := getenv(EnvEngineTokenFile); v != "" {
		cfg.EngineTokenFile = v
	}
	if v := getenv(EnvEngineConfigDB); v != "" {
		cfg.EngineConfigDB = v
	}
	if v := getenv(EnvSelfSigned); v != "" {
		on, err := strconv.ParseBool(v)
		if err != nil {
			return Config{}, fmt.Errorf("%s: %q is not true or false", EnvSelfSigned, v)
		}
		cfg.SelfSigned = on
	}

	fs := flag.NewFlagSet("ssdiskdb-dashboard", flag.ContinueOnError)
	fs.SetOutput(stderr)
	fs.StringVar(&cfg.Host, "host", cfg.Host, "address to listen on (or "+EnvHost+")")
	fs.IntVar(&cfg.Port, "port", cfg.Port, "port to listen on (or "+EnvPort+")")
	fs.StringVar(&cfg.DataDir, "data-dir", cfg.DataDir, "folder for dashboard.sqlite (or "+EnvDataDir+")")
	fs.StringVar(&cfg.EngineAdminAddr, "engine-admin", cfg.EngineAdminAddr, "engine admin API, host:port (or "+EnvEngineAdminAddr+")")
	fs.StringVar(&cfg.EngineTokenFile, "engine-token-file", cfg.EngineTokenFile, "file with the engine admin token (or "+EnvEngineTokenFile+")")
	fs.StringVar(&cfg.EngineConfigDB, "engine-config-db", cfg.EngineConfigDB, "the engine's ssdiskdb-config.sqlite, imported read-only on first start (or "+EnvEngineConfigDB+")")
	fs.BoolVar(&cfg.SelfSigned, "tls-self-signed", cfg.SelfSigned, "serve HTTPS with a certificate made on the first start, when none was uploaded (or "+EnvSelfSigned+")")
	fs.DurationVar(&cfg.ShutdownTimeout, "shutdown-timeout", cfg.ShutdownTimeout, "how long requests may finish after a stop signal")
	fs.BoolVar(&cfg.ShowVersion, "version", false, "print the version and exit")
	if err := fs.Parse(args); err != nil {
		return Config{}, err
	}
	if fs.NArg() > 0 {
		return Config{}, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	if err := cfg.validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func (c Config) validate() error {
	if c.Port < 0 || c.Port > 65535 {
		return fmt.Errorf("port %d is out of range (0-65535)", c.Port)
	}
	if c.DataDir == "" {
		return errors.New("data dir must not be empty")
	}
	if _, _, err := net.SplitHostPort(c.EngineAdminAddr); err != nil {
		return fmt.Errorf("engine admin address %q: %w", c.EngineAdminAddr, err)
	}
	if c.ShutdownTimeout <= 0 {
		return errors.New("shutdown timeout must be positive")
	}
	return nil
}

func parsePort(s string) (int, error) {
	port, err := strconv.Atoi(s)
	if err != nil {
		return 0, fmt.Errorf("port %q is not a number", s)
	}
	return port, nil
}
