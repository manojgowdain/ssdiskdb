package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/spf13/cobra"
)

const startHelp = `Run the engine and the dashboard in the foreground (Ctrl+C stops both).

Usage:
  ssdiskdb start [engine options] [--dashboard-port <n>] [--no-dashboard]

Engine options are passed to ssdiskdb-server, for example:
  --path <folder>       data folder (default ~/.ssdiskdb/data, or SSDISKDB_DATA_DIR)
  --host <address>      address the engine and dashboard listen on
  --port <n>            REST port (default 8971)
  --grpc-port <n>       gRPC port (default 8972)
  --admin-port <n>      loopback admin port for the CLI and dashboard (default 8973)
  --memory <bytes>      most RAM for caches and write buffers (or SSDISKDB_MEMORY; default: an
                        eighth of this machine's RAM, between 16 and 256 MiB)
  --cache <n>           keep at most n hot records in memory, 0 for none (or SSDISKDB_CACHE_ENTRIES)
  --bloom-bits-per-key <n>  filters that skip disk reads for missing keys (default 10, 0 for none)
  --resp-port <n>       port for Redis clients (default off)
  --read-only           reject client writes
  --config <file>       TOML configuration file

Options of this command:
  --dashboard-port <n>  dashboard port (default 8970)
  --no-dashboard        run the engine only
  --command <file>      engine executable (default: ssdiskdb-server next to this program, or on PATH)
  --dashboard-command <file>  dashboard executable (default: ssdiskdb-dashboard, found the same way)

Run it in the background and after reboots with 'ssdiskdb service install'.
`

// startOptions is what start was given: options of its own, and the rest for the engine.
type startOptions struct {
	Command, DashboardCommand string
	Args, DashboardArgs       []string // --arg / --dashboard-arg replace the built argument lists
	Engine                    []string // everything else, passed to ssdiskdb-server start
	DashboardPort             int
	NoDashboard, Help         bool
}

func parseStart(args []string) (startOptions, error) {
	o := startOptions{DashboardPort: 8970}
	for i := 0; i < len(args); i++ {
		name, value, hasValue := strings.Cut(args[i], "=")
		next := func() (string, error) {
			if hasValue {
				return value, nil
			}
			if i+1 >= len(args) {
				return "", fmt.Errorf("%s needs a value", name)
			}
			i++
			return args[i], nil
		}
		var err error
		switch name {
		case "-h", "--help":
			o.Help = true
		case "--no-dashboard":
			o.NoDashboard = true
		case "--command":
			o.Command, err = next()
		case "--dashboard-command":
			o.DashboardCommand, err = next()
		case "--arg", "--dashboard-arg":
			var v string
			if v, err = next(); err == nil {
				if name == "--arg" {
					o.Args = append(o.Args, v)
				} else {
					o.DashboardArgs = append(o.DashboardArgs, v)
				}
			}
		case "--dashboard-port":
			var v string
			if v, err = next(); err == nil {
				if o.DashboardPort, err = strconv.Atoi(v); err != nil || o.DashboardPort < 1 || o.DashboardPort > 65535 {
					err = fmt.Errorf("--dashboard-port must be a port number, not %q", v)
				}
			}
		default:
			o.Engine = append(o.Engine, args[i])
		}
		if err != nil {
			return o, err
		}
	}
	return o, nil
}

// engineFlag returns the value of an engine option, from args or the environment.
func engineFlag(args []string, flag, env string) string {
	for i, a := range args {
		if a == flag && i+1 < len(args) {
			return args[i+1]
		}
		if v, ok := strings.CutPrefix(a, flag+"="); ok {
			return v
		}
	}
	return os.Getenv(env)
}

// findProgram looks for name next to this program, then on PATH.
func findProgram(name string) (string, error) {
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if self, err := os.Executable(); err == nil {
		if resolved, err := filepath.EvalSymlinks(self); err == nil {
			self = resolved
		}
		candidate := filepath.Join(filepath.Dir(self), name)
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate, nil
		}
	}
	return exec.LookPath(name)
}

type startRecord struct {
	Command string   `json:"command"`
	Args    []string `json:"args"`
}

func startCommand(w io.Writer) *cobra.Command {
	return &cobra.Command{
		Use:                "start",
		Short:              "Run the engine and the dashboard in the foreground",
		DisableFlagParsing: true,
		RunE: func(cmd *cobra.Command, args []string) error {
			o, err := parseStart(args)
			if err != nil {
				return err
			}
			if o.Help {
				_, err := fmt.Fprint(w, startHelp)
				return err
			}
			return runStart(cmd.Context(), w, o)
		},
	}
}

func runStart(ctx context.Context, w io.Writer, o startOptions) error {
	if ctx == nil {
		ctx = context.Background()
	}
	command := o.Command
	if command == "" {
		found, err := findProgram("ssdiskdb-server")
		if err != nil {
			return errors.New("cannot find ssdiskdb-server next to this program or on PATH; install SSDiskDB again or pass --command <file>")
		}
		command = found
	}
	engineArgs, dataDir := o.Args, ""
	if len(engineArgs) == 0 {
		engineArgs = append([]string{"start"}, o.Engine...)
		dataDir = engineFlag(o.Engine, "--path", "SSDISKDB_DATA_DIR")
		if dataDir == "" {
			dataDir = engine.DefaultDataDir()
			engineArgs = append(engineArgs, "--path", dataDir)
		}
		if err := os.MkdirAll(dataDir, 0o700); err != nil {
			return err
		}
	}
	record, _ := json.Marshal(startRecord{Command: command, Args: engineArgs})
	_ = os.WriteFile(commandPath(), record, 0o600)

	p := exec.CommandContext(ctx, command, engineArgs...)
	p.Stdout, p.Stderr = w, w
	if err := p.Start(); err != nil {
		return err
	}
	exited := make(chan error, 1)
	go func() { exited <- p.Wait() }()
	if err := os.WriteFile(pidPath(), []byte(strconv.Itoa(p.Process.Pid)), 0o600); err != nil {
		_ = p.Process.Kill()
		return err
	}
	defer func() { _ = os.Remove(pidPath()) }()

	dashboard, err := startDashboard(ctx, w, o, dataDir, exited)
	if err != nil {
		_ = p.Process.Kill()
		return fmt.Errorf("%w (so the engine was stopped: %v)", err, <-exited)
	}
	if dashboard != nil {
		_ = os.WriteFile(dashboardPidPath(), []byte(strconv.Itoa(dashboard.Process.Pid)), 0o600)
		defer func() {
			_ = dashboard.Process.Kill()
			_, _ = dashboard.Process.Wait()
			_ = os.Remove(dashboardPidPath())
		}()
	}
	return <-exited
}

// startDashboard starts the dashboard once the engine has written its admin
// token, wired to the engine as the service does. It returns nil when there is
// no dashboard to start.
func startDashboard(ctx context.Context, w io.Writer, o startOptions, dataDir string, engineExited chan error) (*exec.Cmd, error) {
	if o.NoDashboard || (o.DashboardCommand == "" && len(o.DashboardArgs) == 0 && dataDir == "") {
		return nil, nil
	}
	command := o.DashboardCommand
	if command == "" {
		found, err := findProgram("ssdiskdb-dashboard")
		if err != nil {
			_, _ = fmt.Fprintln(w, "Dashboard not started: ssdiskdb-dashboard is not next to this program or on PATH.")
			return nil, nil
		}
		command = found
	}
	args := o.DashboardArgs
	if len(args) == 0 {
		token := filepath.Join(dataDir, "admin.token")
		for deadline := time.Now().Add(60 * time.Second); ; {
			if info, err := os.Stat(token); err == nil && info.Size() > 0 {
				break
			}
			select {
			case err := <-engineExited:
				engineExited <- err
				return nil, nil // the engine stopped; runStart reports how
			case <-time.After(200 * time.Millisecond):
			}
			if time.Now().After(deadline) {
				return nil, errors.New("the engine did not write its admin token within 60 seconds; the dashboard was not started")
			}
		}
		adminPort := engineFlag(o.Engine, "--admin-port", "SSDISKDB_ADMIN_PORT")
		if adminPort == "" {
			adminPort = "8973"
		}
		dashboardDir := os.Getenv("SSDISKDB_DASHBOARD_DATA_DIR")
		if dashboardDir == "" {
			dashboardDir = filepath.Join(filepath.Dir(filepath.Clean(dataDir)), "dashboard")
		}
		args = []string{"--port", strconv.Itoa(o.DashboardPort), "--data-dir", dashboardDir,
			"--engine-config-db", filepath.Join(dataDir, "ssdiskdb-config.sqlite"),
			"--engine-token-file", token, "--engine-admin", "127.0.0.1:" + adminPort}
		if host := engineFlag(o.Engine, "--host", "SSDISKDB_HOST"); host != "" {
			args = append(args, "--host", host)
		}
	}
	d := exec.CommandContext(ctx, command, args...)
	d.Stdout, d.Stderr = w, w
	if err := d.Start(); err != nil {
		return nil, fmt.Errorf("cannot start the dashboard: %w", err)
	}
	if len(o.DashboardArgs) == 0 {
		_, _ = fmt.Fprintf(w, "Dashboard: http://127.0.0.1:%d\n", o.DashboardPort)
	}
	return d, nil
}

func lifecycleCommands(w io.Writer) []*cobra.Command {
	stop := &cobra.Command{Use: "stop", Short: "Stop the engine and dashboard that 'ssdiskdb start' runs", Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			killPidFile(dashboardPidPath())
			if !killPidFile(pidPath()) {
				_, err := fmt.Fprintln(w, "already stopped")
				return err
			}
			_, err := fmt.Fprintln(w, "stopped")
			return err
		}}
	status := &cobra.Command{Use: "status", Short: "Show whether 'ssdiskdb start' is running", Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			b, err := os.ReadFile(pidPath())
			if err != nil {
				_, err = fmt.Fprintln(w, "stopped")
				return err
			}
			_, err = fmt.Fprintf(w, "running (pid %s)\n", strings.TrimSpace(string(b)))
			return err
		}}
	restart := &cobra.Command{Use: "restart", Short: "Restart the engine that 'ssdiskdb start' ran last", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			raw, err := os.ReadFile(commandPath())
			if err != nil {
				return errors.New("restart unavailable: no previous start command")
			}
			var last startRecord
			if json.Unmarshal(raw, &last) != nil {
				last = startRecord{Command: string(raw)}
			}
			killPidFile(pidPath())
			return runStart(cmd.Context(), w, startOptions{Command: last.Command, Args: last.Args, NoDashboard: true})
		}}
	health := &cobra.Command{Use: "health", Short: "Check that the engine (and with --dashboard-port, the dashboard) answers", Args: cobra.NoArgs}
	port := 8971
	if v, err := strconv.Atoi(os.Getenv("SSDISKDB_PORT")); err == nil {
		port = v
	}
	health.Flags().Int("port", port, "engine REST port (or SSDISKDB_PORT)")
	health.Flags().Int("dashboard-port", 0, "also check the dashboard on this port")
	health.RunE = func(c *cobra.Command, _ []string) error {
		p, _ := c.Flags().GetInt("port")
		body, err := getHealth(fmt.Sprintf("http://127.0.0.1:%d/health", p))
		if err != nil {
			return fmt.Errorf("engine unhealthy: %w", err)
		}
		if _, err := fmt.Fprintln(w, body); err != nil {
			return err
		}
		if d, _ := c.Flags().GetInt("dashboard-port"); d > 0 {
			if _, err := getHealth(fmt.Sprintf("http://127.0.0.1:%d/healthz", d)); err != nil {
				return fmt.Errorf("dashboard unhealthy: %w", err)
			}
			_, err := fmt.Fprintln(w, "dashboard: ok")
			return err
		}
		return nil
	}
	return []*cobra.Command{startCommand(w), stop, restart, status, health}
}

func getHealth(url string) (string, error) {
	return getHealthFrom(&http.Client{Timeout: 3 * time.Second}, url)
}

func getHealthFrom(client *http.Client, url string) (string, error) {
	resp, err := client.Get(url)
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	text := strings.TrimSpace(string(body))
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("HTTP %d %s", resp.StatusCode, text)
	}
	var reply struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(body, &reply) != nil || reply.Status == "" {
		return "", fmt.Errorf("%s did not answer as SSDiskDB: %.80s", url, text)
	}
	if reply.Status != "ok" {
		return text, fmt.Errorf("status %s: %s", reply.Status, text)
	}
	return text, nil
}

// killPidFile stops the process named in a pid file and removes the file.
func killPidFile(path string) bool {
	b, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	if pid, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil {
		if p, err := os.FindProcess(pid); err == nil {
			_ = p.Kill()
		}
	}
	_ = os.Remove(path)
	return true
}

func pidPath() string          { return filepath.Join(os.TempDir(), "ssdiskdb.pid") }
func dashboardPidPath() string { return filepath.Join(os.TempDir(), "ssdiskdb-dashboard.pid") }
func commandPath() string      { return filepath.Join(os.TempDir(), "ssdiskdb.command") }
