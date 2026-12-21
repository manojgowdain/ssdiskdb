// Command ssdiskdb is the SSDiskDB 1.0 CLI. It prints its version until it is ported
// (see project-phases/).
package main

import (
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/version"
	"github.com/spf13/cobra"
)

func main() {
	if err := run(os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run writes the program's output to w.
func run(w io.Writer) error {
	root := &cobra.Command{Use: "ssdiskdb", Short: "Persistent Storage. Intelligent Caching.", SilenceUsage: true}
	root.SetOut(w)
	root.SetErr(w)
	root.SetArgs(os.Args[1:])
	root.AddCommand(&cobra.Command{Use: "version", Short: "Print versions", RunE: func(cmd *cobra.Command, _ []string) error {
		_, err := fmt.Fprintf(cmd.OutOrStdout(), "ssdiskdb %s\nserver %s\ndashboard %s\n", version.Version, version.Version, version.Version)
		return err
	}})
	config := &cobra.Command{Use: "config", Short: "Read or update configuration"}
	var configPath string
	config.PersistentFlags().StringVar(&configPath, "path", defaultConfigPath(), "configuration file")
	config.AddCommand(&cobra.Command{Use: "get", RunE: func(cmd *cobra.Command, _ []string) error {
		return runConfig(cmd.OutOrStdout(), []string{"--path", configPath, "get"})
	}})
	config.AddCommand(&cobra.Command{Use: "set key=value", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		return runConfig(cmd.OutOrStdout(), []string{"--path", configPath, "set", args[0]})
	}})
	root.AddCommand(config)
	for _, name := range []string{"start", "stop", "restart", "status", "health"} {
		root.AddCommand(lifecycleCommand(name, w))
	}
	root.AddCommand(serviceCommand(w))
	for _, name := range []string{"start", "stop", "restart", "status", "health", "service", "db", "ttl", "expire", "persist", "info", "backup", "restore", "verify", "credentials", "server", "subaccount", "migrate", "self"} {
		if name == "start" || name == "stop" || name == "restart" || name == "status" || name == "health" {
			continue
		}
		root.AddCommand(&cobra.Command{Use: name, RunE: func(cmd *cobra.Command, _ []string) error { return fmt.Errorf("%s is not implemented yet", cmd.Name()) }})
	}
	return root.Execute()
}

func serviceCommand(w io.Writer) *cobra.Command {
	service := &cobra.Command{Use: "service", Short: "Manage system services"}
	for _, action := range []string{"install", "uninstall", "start", "stop", "status", "logs"} {
		action := action
		service.AddCommand(&cobra.Command{Use: action, RunE: func(_ *cobra.Command, _ []string) error {
			if runtime.GOOS != "linux" {
				return fmt.Errorf("service %s is supported on Linux systemd hosts", action)
			}
			if action == "install" {
				return fmt.Errorf("install requires root and a packaged unit layout")
			}
			unit := "ssdiskdb-engine.service"
			args := []string{action, unit}
			if action == "logs" {
				args = []string{"-u", unit, "--no-pager"}
			}
			cmd := exec.Command("systemctl", args...)
			cmd.Stdout, cmd.Stderr = w, w
			return cmd.Run()
		}})
	}
	return service
}

func lifecycleCommand(name string, w io.Writer) *cobra.Command {
	cmd := &cobra.Command{Use: name}
	if name == "health" {
		cmd.Flags().Int("port", 8970, "HTTP health port")
	}
	if name == "start" {
		cmd.Flags().String("command", "", "server executable")
		cmd.Flags().StringArray("arg", nil, "argument passed to the server (repeatable)")
		cmd.Flags().String("dashboard-command", "", "dashboard executable")
		cmd.Flags().StringArray("dashboard-arg", nil, "argument passed to dashboard (repeatable)")
	}
	cmd.RunE = func(c *cobra.Command, _ []string) error {
		if name == "start" {
			command, _ := c.Flags().GetString("command")
			args, _ := c.Flags().GetStringArray("arg")
			dashboard, _ := c.Flags().GetString("dashboard-command")
			dashboardArgs, _ := c.Flags().GetStringArray("dashboard-arg")
			if command == "" {
				return fmt.Errorf("start requires --command")
			}
			_ = os.WriteFile(commandPath(), []byte(command), 0600)
			p := exec.Command(command, args...)
			p.Stdout, p.Stderr = w, w
			if err := p.Start(); err != nil {
				return err
			}
			if err := os.WriteFile(pidPath(), []byte(strconv.Itoa(p.Process.Pid)), 0600); err != nil {
				_ = p.Process.Kill()
				return err
			}
			if dashboard != "" {
				d := exec.Command(dashboard, dashboardArgs...)
				if err := d.Start(); err != nil {
					_ = p.Process.Kill()
					return err
				}
				_ = os.WriteFile(filepath.Join(os.TempDir(), "ssdiskdb-dashboard.pid"), []byte(strconv.Itoa(d.Process.Pid)), 0600)
			}
			return p.Wait()
		}
		if name == "status" {
			b, err := os.ReadFile(pidPath())
			if err != nil {
				_, err = fmt.Fprintln(w, "stopped")
				return err
			}
			_, err = fmt.Fprintf(w, "running (pid %s)\n", b)
			return err
		}
		if name == "stop" {
			if b, e := os.ReadFile(filepath.Join(os.TempDir(), "ssdiskdb-dashboard.pid")); e == nil {
				if pid, e2 := strconv.Atoi(string(b)); e2 == nil {
					if p, e3 := os.FindProcess(pid); e3 == nil {
						_ = p.Kill()
					}
				}
				_ = os.Remove(filepath.Join(os.TempDir(), "ssdiskdb-dashboard.pid"))
			}
			b, err := os.ReadFile(pidPath())
			if err != nil {
				_, err = fmt.Fprintln(w, "already stopped")
				return err
			}
			pid, err := strconv.Atoi(string(b))
			if err == nil {
				if p, e := os.FindProcess(pid); e == nil {
					_ = p.Kill()
				}
			}
			_ = os.Remove(pidPath())
			_, err = fmt.Fprintln(w, "stopped")
			return err
		}
		if name == "restart" {
			command, err := os.ReadFile(commandPath())
			if err != nil {
				return fmt.Errorf("restart unavailable: no previous start command")
			}
			if b, e := os.ReadFile(pidPath()); e == nil {
				if pid, e2 := strconv.Atoi(string(b)); e2 == nil {
					if p, e3 := os.FindProcess(pid); e3 == nil {
						_ = p.Kill()
					}
				}
				_ = os.Remove(pidPath())
			}
			args, _ := c.Flags().GetStringArray("arg")
			p := exec.Command(string(command), args...)
			p.Stdout, p.Stderr = w, w
			if err := p.Start(); err != nil {
				return err
			}
			if err := os.WriteFile(pidPath(), []byte(strconv.Itoa(p.Process.Pid)), 0600); err != nil {
				_ = p.Process.Kill()
				return err
			}
			return p.Wait()
		}
		if name == "health" {
			p, _ := c.Flags().GetInt("port")
			client := http.Client{Timeout: 2 * time.Second}
			resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/health", p))
			if err != nil {
				return fmt.Errorf("unhealthy: %w", err)
			}
			defer resp.Body.Close()
			if resp.StatusCode >= 300 {
				return fmt.Errorf("unhealthy: HTTP %d", resp.StatusCode)
			}
			_, err = fmt.Fprintln(w, "ok")
			return err
		}
		return fmt.Errorf("%s requires server integration", name)
	}
	return cmd
}

func pidPath() string     { return filepath.Join(os.TempDir(), "ssdiskdb.pid") }
func commandPath() string { return filepath.Join(os.TempDir(), "ssdiskdb.command") }

func printHelp(w io.Writer) error {
	_, err := fmt.Fprint(w, `SSDiskDB CLI - Persistent Storage. Intelligent Caching.

Usage:
  ssdiskdb <command> [options]

Commands:
  start       Starts the local database and web dashboard
  stop        Stops a running local server
  restart     Restarts the local server
  status      Shows server status
  health      Runs health checks
  service     Manages the background service
  config      Reads or updates configuration
  db          Lists and runs data API operations
  ttl         Reads a key's remaining TTL
  expire      Sets a key's TTL
  persist     Removes a key's expiration
  info        Shows storage and performance information
  backup      Creates a consistent backup
  restore     Restores a backup
  verify      Verifies a backup
  credentials Creates or updates the dashboard admin account
  server      Manages allowed remote servers
  subaccount  Manages dashboard sub-accounts
  migrate     Migrates data from Redis
  self        Updates or removes this installation
  version     Prints CLI, server and dashboard versions

Global options:
  --path <path>   Database directory (default: ~/.ssdiskdb/data)
  --help          Show this help
`)
	return err
}

func runConfig(w io.Writer, args []string) error {
	fs := flag.NewFlagSet("config", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	path := fs.String("path", defaultConfigPath(), "configuration file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() == 0 || fs.Arg(0) == "get" {
		data, err := os.ReadFile(*path)
		if os.IsNotExist(err) {
			_, err = fmt.Fprintln(w, "{}")
			return err
		}
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	}
	if fs.Arg(0) != "set" || fs.NArg() < 2 {
		return fmt.Errorf("usage: ssdiskdb config [--path file] get|set <key=value>")
	}
	if err := os.MkdirAll(filepath.Dir(*path), 0700); err != nil {
		return err
	}
	return os.WriteFile(*path, []byte(fs.Arg(1)+"\n"), 0600)
}

func defaultConfigPath() string {
	if d, err := os.UserConfigDir(); err == nil {
		return filepath.Join(d, "ssdiskdb", "config.toml")
	}
	return filepath.Join(".", ".ssdiskdb", "config.toml")
}
