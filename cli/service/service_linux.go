package service

import (
	"bytes"
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	unitDir       = "/etc/systemd/system"
	stateDir      = "/var/lib/ssdiskdb"
	configDir     = "/etc/ssdiskdb"
	serverUnit    = "ssdiskdb-server.service"
	dashboardUnit = "ssdiskdb-dashboard.service"
	managedHeader = "# Managed by ssdiskdb service install.\n"
)

//go:embed ssdiskdb-server.service ssdiskdb-dashboard.service
var templates embed.FS

var units = []string{serverUnit, dashboardUnit}

// Run manages the two services together. Install and uninstall are serialized
// so a retry cannot race a concurrent removal of the unit files. from is a data
// folder that a new installation starts with (see importData), or "".
func Run(ctx context.Context, out io.Writer, action, from string) error {
	switch action {
	case "install", "uninstall":
		if os.Geteuid() != 0 {
			return fmt.Errorf("service %s requires root (run with sudo)", action)
		}
		lock, err := os.OpenFile("/run/ssdiskdb-service.lock", os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return err
		}
		// Closing the file releases the flock.
		defer func() { _ = lock.Close() }()
		if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
			return err
		}
		if err := command(ctx, io.Discard, "systemctl", "show-environment"); err != nil {
			return fmt.Errorf("a running systemd manager is required: %w", err)
		}
		if action == "install" {
			return install(ctx, out, from)
		}
		return uninstall(ctx, out)
	case "start", "stop", "status":
		return command(ctx, out, "systemctl", append([]string{action, "--no-pager"}, units...)...)
	case "logs":
		return command(ctx, out, "journalctl", "--no-pager", "-u", serverUnit, "-u", dashboardUnit)
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}

func command(ctx context.Context, out io.Writer, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return nil
}

// programDir has the programs the units start: /usr/bin when this command comes
// from a .deb or .rpm package, else the installer's links in /usr/local/bin.
func programDir() string {
	if exe, err := os.Executable(); err == nil && filepath.Dir(exe) == "/usr/bin" {
		return "/usr/bin"
	}
	return "/usr/local/bin"
}

func install(ctx context.Context, out io.Writer, from string) error {
	for _, binary := range []string{"ssdiskdb-server", "ssdiskdb-dashboard"} {
		path := filepath.Join(programDir(), binary)
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0111 == 0 {
			return fmt.Errorf("missing executable %s; install the SSDiskDB release bundle first", path)
		}
	}
	// Refuse to replace an externally managed unit or a symlink.
	if _, err := installedUnits(); err != nil {
		return err
	}
	uid, gid, err := serviceAccount(ctx, out)
	if err != nil {
		return err
	}
	if err := ensureStateDirectory(uid, gid); err != nil {
		return err
	}
	if err := importData(out, from, filepath.Join(stateDir, "data"), func(path string) error { return os.Chown(path, uid, gid) }); err != nil {
		return err
	}
	if err := os.MkdirAll(configDir, 0755); err != nil {
		return err
	}
	// A new installation turns on the Redis listener; an existing file is kept.
	if _, err := os.Lstat(engineConfigFile); os.IsNotExist(err) {
		config, err := redisConfig()
		if err != nil {
			return err
		}
		if err := createFile(engineConfigFile, []byte(config), 0640, 0, gid); err != nil {
			return err
		}
	}
	for _, unit := range units {
		data, err := templates.ReadFile(unit)
		if err != nil {
			return err
		}
		data = bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n"))
		data = bytes.ReplaceAll(data, []byte("ExecStart=/usr/local/bin/"), []byte("ExecStart="+programDir()+"/"))
		if err := createFile(filepath.Join(unitDir, unit), data, 0644, 0, 0); err != nil {
			return err
		}
	}
	if err := command(ctx, out, "systemctl", "daemon-reload"); err != nil {
		return err
	}
	if err := command(ctx, out, "systemctl", append([]string{"enable", "--now"}, units...)...); err != nil {
		return err
	}
	if err := printSetupLink(ctx, out); err != nil {
		return err
	}
	for _, unit := range units {
		if err := command(ctx, out, "systemctl", "is-active", "--quiet", unit); err != nil {
			return fmt.Errorf("%s did not start successfully: %w", unit, err)
		}
	}
	return nil
}

// engineConfigFile holds the engine's settings, including the Redis password,
// so only root and the ssdiskdb group can read it.
var engineConfigFile = filepath.Join(configDir, "config.toml")

// engineConfigPath is the installed service's engine config file, or "".
func engineConfigPath() string {
	if _, err := os.Stat(filepath.Join(unitDir, serverUnit)); err != nil {
		return ""
	}
	return engineConfigFile
}

func serviceAccount(ctx context.Context, out io.Writer) (int, int, error) {
	account, err := user.Lookup("ssdiskdb")
	var unknown user.UnknownUserError
	if errors.As(err, &unknown) {
		if err := command(ctx, out, "useradd", "--system", "--user-group", "--no-create-home", "--home-dir", stateDir, "--shell", "/usr/sbin/nologin", "ssdiskdb"); err != nil {
			return 0, 0, err
		}
		account, err = user.Lookup("ssdiskdb")
	}
	if err != nil {
		return 0, 0, err
	}
	group, err := user.LookupGroup("ssdiskdb")
	if err != nil {
		return 0, 0, err
	}
	uid, uidErr := strconv.Atoi(account.Uid)
	gid, gidErr := strconv.Atoi(group.Gid)
	if uidErr != nil || gidErr != nil || uid <= 0 || gid <= 0 || account.Gid != group.Gid {
		return 0, 0, fmt.Errorf("ssdiskdb must be a non-root account in the ssdiskdb group")
	}
	return uid, gid, nil
}

func ensureStateDirectory(uid, gid int) error {
	if err := os.Mkdir(stateDir, 0700); err == nil {
		if err := os.Chown(stateDir, uid, gid); err != nil {
			_ = os.Remove(stateDir)
			return err
		}
		return nil
	} else if !os.IsExist(err) {
		return err
	}
	info, err := os.Lstat(stateDir)
	if err != nil {
		return err
	}
	stat := info.Sys().(*syscall.Stat_t)
	if !info.IsDir() || info.Mode().Perm() != 0700 || stat.Uid != uint32(uid) || stat.Gid != uint32(gid) {
		return fmt.Errorf("%s must be owned by ssdiskdb:ssdiskdb with mode 0700", stateDir)
	}
	return nil
}

// Existing configuration and locally edited managed units survive reinstall.
// Publish a complete file atomically so interruption cannot leave a partial unit.
func createFile(path string, data []byte, mode os.FileMode, uid, gid int) error {
	if _, err := os.Lstat(path); err == nil {
		return nil
	} else if !os.IsNotExist(err) {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".ssdiskdb-*")
	if err != nil {
		return err
	}
	// The file is hard-linked into place below; this removes the temporary name.
	// A failure only leaves a stray temporary file, so it is not reported.
	defer func() { _ = os.Remove(f.Name()) }()
	if err = f.Chown(uid, gid); err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		_, err = f.Write(data)
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Link(f.Name(), path); err != nil && !os.IsExist(err) {
		return err
	}
	return nil
}

func installedUnits() ([]string, error) {
	var installed []string
	for _, name := range units {
		path := filepath.Join(unitDir, name)
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("%s is not a managed SSDiskDB unit", path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		if !bytes.HasPrefix(data, []byte(managedHeader)) {
			return nil, fmt.Errorf("%s is not a managed SSDiskDB unit", path)
		}
		installed = append(installed, name)
	}
	return installed, nil
}

func uninstall(ctx context.Context, out io.Writer) error {
	installed, err := installedUnits()
	if err != nil {
		return err
	}
	if err := command(ctx, out, "systemctl", "daemon-reload"); err != nil || len(installed) == 0 {
		return err
	}
	if err := command(ctx, out, "systemctl", append([]string{"disable", "--now"}, installed...)...); err != nil {
		return err
	}
	for _, name := range installed {
		if err := os.Remove(filepath.Join(unitDir, name)); err != nil {
			return err
		}
	}
	return command(ctx, out, "systemctl", "daemon-reload")
}

func printSetupLink(ctx context.Context, out io.Writer) error {
	const dashboard = "http://127.0.0.1:8970"
	// The setup token belongs to the currently running dashboard invocation.
	// Poll briefly for its startup message; configured dashboards omit the token.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && ctx.Err() == nil {
		invocation, err := exec.CommandContext(ctx, "systemctl", "show", dashboardUnit, "--property=InvocationID", "--value").Output()
		if err == nil && strings.TrimSpace(string(invocation)) != "" {
			logs, _ := exec.CommandContext(ctx, "journalctl", "--no-pager", "-o", "cat", "_SYSTEMD_INVOCATION_ID="+strings.TrimSpace(string(invocation))).Output()
			for _, line := range strings.Split(string(logs), "\n") {
				if token, ok := strings.CutPrefix(line, "Dashboard setup token: "); ok {
					_, err := fmt.Fprintf(out, "Dashboard setup: %s/setup?token=%s\n", dashboard, url.QueryEscape(strings.TrimSpace(token)))
					return err
				}
				if strings.Contains(line, "ssdiskdb-dashboard listening") {
					_, err := fmt.Fprintf(out, "Dashboard: %s\n", dashboard)
					return err
				}
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	_, err := fmt.Fprintf(out, "Dashboard: %s\nUse 'ssdiskdb service logs' to view the setup token.\n", dashboard)
	return err
}
