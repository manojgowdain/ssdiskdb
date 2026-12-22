//go:build darwin || windows

package service

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

type nativeConfig struct {
	Home          string
	CLI           string
	Server        string
	Dashboard     string
	ServerPort    int
	GRPCPort      int
	AdminPort     int
	DashboardPort int
}

func nativeHome(defaultHome string) (string, error) {
	if home := os.Getenv("SSDISKDB_SERVICE_HOME"); home != "" {
		return filepath.Abs(home)
	}
	if defaultHome != "" {
		return defaultHome, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, ".ssdiskdb"), nil
}

func nativeID(home string) string {
	if runtime.GOOS == "windows" {
		home = strings.ToLower(home)
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(home)))[:12]
}

func xmlText(value string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(value))
	return b.String()
}

func manifestPath(home string) string { return filepath.Join(home, "native-service.json") }

func readNativeConfig(home string) (nativeConfig, error) {
	var cfg nativeConfig
	data, err := os.ReadFile(manifestPath(home))
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(data, &cfg); err != nil {
		return cfg, err
	}
	if cfg.Home != home || cfg.CLI == "" || cfg.Server == "" || cfg.Dashboard == "" {
		return cfg, fmt.Errorf("invalid service configuration in %s", manifestPath(home))
	}
	return cfg, nil
}

func prepareNativeConfig(home string) (nativeConfig, error) {
	cfg, err := readNativeConfig(home)
	if err == nil || !os.IsNotExist(err) {
		return cfg, err
	}
	cfg.Home = home
	cfg.CLI, err = os.Executable()
	if err != nil {
		return cfg, err
	}
	// Keep the release's stable bin directory (including installer symlinks).
	suffix := ""
	if runtime.GOOS == "windows" {
		suffix = ".exe"
	}
	cfg.Server = filepath.Join(filepath.Dir(cfg.CLI), "ssdiskdb-server"+suffix)
	cfg.Dashboard = filepath.Join(filepath.Dir(cfg.CLI), "ssdiskdb-dashboard"+suffix)
	for _, binary := range []string{cfg.Server, cfg.Dashboard} {
		info, err := os.Stat(binary)
		if err != nil || !info.Mode().IsRegular() {
			return cfg, fmt.Errorf("missing executable %s; install the complete SSDiskDB bundle", binary)
		}
	}
	ports := []struct {
		value *int
		env   string
		def   int
	}{{&cfg.ServerPort, "SSDISKDB_PORT", 8971}, {&cfg.GRPCPort, "SSDISKDB_GRPC_PORT", 8972}, {&cfg.AdminPort, "SSDISKDB_ADMIN_PORT", 8973}, {&cfg.DashboardPort, "SSDISKDB_DASHBOARD_PORT", 8970}}
	used := map[int]bool{}
	for _, port := range ports {
		*port.value = port.def
		if value := os.Getenv(port.env); value != "" {
			*port.value, err = strconv.Atoi(value)
			if err != nil || *port.value < 1 || *port.value > 65535 {
				return cfg, fmt.Errorf("invalid %s", port.env)
			}
		}
		if used[*port.value] {
			return cfg, fmt.Errorf("service ports must be distinct")
		}
		used[*port.value] = true
	}
	if err := cfg.checkPorts(); err != nil {
		return cfg, err
	}
	for _, dir := range []string{home, cfg.dataDir(), cfg.dashboardDir(), filepath.Join(home, "logs")} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return cfg, err
		}
	}
	// A new installation turns on the Redis listener (see redis.go); an existing file is kept.
	if _, err := os.Lstat(cfg.configPath()); os.IsNotExist(err) {
		config, err := redisConfig()
		if err != nil {
			return cfg, err
		}
		if err := os.WriteFile(cfg.configPath(), []byte(config), 0600); err != nil {
			return cfg, err
		}
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return cfg, err
	}
	f, err := os.CreateTemp(home, ".native-service-*")
	if err != nil {
		return cfg, err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return cfg, err
	}
	return cfg, os.Rename(f.Name(), manifestPath(home))
}

func (c nativeConfig) dataDir() string      { return filepath.Join(c.Home, "data") }
func (c nativeConfig) dashboardDir() string { return filepath.Join(c.Home, "dashboard") }
func (c nativeConfig) logPath(role string) string {
	return filepath.Join(c.Home, "logs", role+".log")
}

func (c nativeConfig) configPath() string { return filepath.Join(c.Home, "config.toml") }

func (c nativeConfig) serverArgs() []string {
	args := []string{"start", "--path", c.dataDir(), "--port", strconv.Itoa(c.ServerPort), "--grpc-port", strconv.Itoa(c.GRPCPort), "--admin-port", strconv.Itoa(c.AdminPort)}
	// Installations from before the config file start without it.
	if _, err := os.Stat(c.configPath()); err == nil {
		args = append(args, "--config", c.configPath())
	}
	return args
}

// engineConfigPath is the installed service's engine config file, or "".
func engineConfigPath() string {
	defaultHome := ""
	if runtime.GOOS == "darwin" && os.Geteuid() == 0 {
		defaultHome = "/Library/Application Support/SSDiskDB"
	}
	home, err := nativeHome(defaultHome)
	if err != nil {
		return ""
	}
	if _, err := os.Stat(manifestPath(home)); err != nil {
		return ""
	}
	return filepath.Join(home, "config.toml")
}

func (c nativeConfig) dashboardArgs() []string {
	return []string{"--data-dir", c.dashboardDir(), "--engine-config-db", filepath.Join(c.dataDir(), "ssdiskdb-config.sqlite"), "--engine-token-file", filepath.Join(c.dataDir(), "admin.token"), "--engine-admin", fmt.Sprintf("127.0.0.1:%d", c.AdminPort), "--port", strconv.Itoa(c.DashboardPort)}
}

func (c nativeConfig) checkPorts() error {
	for _, port := range []int{c.ServerPort, c.GRPCPort, c.AdminPort, c.DashboardPort} {
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			return fmt.Errorf("service port %d is unavailable: %w", port, err)
		}
		listener.Close()
	}
	return nil
}

func (c nativeConfig) healthy(ctx context.Context) bool {
	client := http.Client{Timeout: time.Second}
	for _, endpoint := range []struct{ url, service string }{
		{fmt.Sprintf("http://127.0.0.1:%d/health", c.ServerPort), "ssdiskdb"},
		{fmt.Sprintf("http://127.0.0.1:%d/healthz", c.DashboardPort), "ssdiskdb-dashboard"},
	} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.url, nil)
		if err != nil {
			return false
		}
		res, err := client.Do(req)
		if err != nil {
			return false
		}
		var health struct{ Service, Status string }
		err = json.NewDecoder(res.Body).Decode(&health)
		res.Body.Close()
		if err != nil || res.StatusCode != 200 || health.Service != endpoint.service || health.Status != "ok" {
			return false
		}
	}
	return true
}

func (c nativeConfig) waitHealthy(ctx context.Context, out io.Writer) error {
	deadline, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for deadline.Err() == nil {
		if c.healthy(deadline) {
			_, err := fmt.Fprintf(out, "Dashboard: http://127.0.0.1:%d\nUse 'ssdiskdb service logs' for the initial setup token.\n", c.DashboardPort)
			return err
		}
		time.Sleep(250 * time.Millisecond)
	}
	return fmt.Errorf("services did not become healthy; run 'ssdiskdb service logs'")
}

func (c nativeConfig) logs(out io.Writer) error {
	for _, role := range []string{"server", "dashboard", "supervisor"} {
		f, err := os.Open(c.logPath(role))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "\n--- %s ---\n", role)
		if err == nil {
			_, err = io.Copy(out, f)
		}
		f.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func nativeCommand(ctx context.Context, out io.Writer, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return nil
}
