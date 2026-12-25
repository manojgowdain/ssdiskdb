package service

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

type launchdService struct {
	home, domain, directory, user string
}

var launchdRoles = []string{"server", "dashboard"}

func launchdLocation(ctx context.Context) (launchdService, error) {
	var location launchdService
	var defaultHome string
	if os.Geteuid() == 0 {
		defaultHome = "/Library/Application Support/SSDiskDB"
		location.domain = "system"
		location.directory = "/Library/LaunchDaemons"
	} else {
		userHome, err := os.UserHomeDir()
		if err != nil {
			return location, err
		}
		location.directory = filepath.Join(userHome, "Library", "LaunchAgents")
		location.domain = fmt.Sprintf("gui/%d", os.Getuid())
		if exec.CommandContext(ctx, "launchctl", "print", location.domain).Run() != nil {
			location.domain = fmt.Sprintf("user/%d", os.Getuid())
		}
	}
	var err error
	location.home, err = nativeHome(defaultHome)
	return location, err
}

func (l launchdService) label(role string) string {
	return "com.ssdiskdb." + nativeID(l.home) + "." + role
}

func (l launchdService) target(role string) string { return l.domain + "/" + l.label(role) }
func (l launchdService) plist(role string) string {
	return filepath.Join(l.directory, l.label(role)+".plist")
}

// from is a data folder that a new installation starts with (see importData), or "".
func Run(ctx context.Context, out io.Writer, action, from string) error {
	location, err := launchdLocation(ctx)
	if err != nil {
		return err
	}
	if action == "install" {
		if err := os.MkdirAll(location.home, 0700); err != nil {
			return err
		}
	}
	lock, err := os.OpenFile(filepath.Join(location.home, "service.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if os.IsNotExist(err) && action == "uninstall" {
		return nil
	}
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	cfg, err := readNativeConfig(location.home)
	if action == "install" {
		cfg, err = prepareNativeConfig(location.home)
	}
	if os.IsNotExist(err) && action == "uninstall" {
		return nil
	}
	if err != nil {
		return fmt.Errorf("service configuration: %w", err)
	}
	switch action {
	case "install":
		if location.domain == "system" {
			location.user, err = prepareDaemonOwner(cfg)
			if err != nil {
				return err
			}
		}
		var own func(string) error
		if info, err := os.Stat(cfg.dataDir()); err != nil {
			return err
		} else if owner := info.Sys().(*syscall.Stat_t); os.Geteuid() == 0 {
			own = func(path string) error { return os.Chown(path, int(owner.Uid), int(owner.Gid)) }
		}
		if err := importData(out, from, cfg.dataDir(), own); err != nil {
			return err
		}
		if err := location.register(cfg); err != nil {
			return err
		}
		return location.start(ctx, out, cfg)
	case "start":
		return location.start(ctx, out, cfg)
	case "stop":
		return location.stop(ctx, out)
	case "uninstall":
		if err := location.checkPlists(); err != nil {
			return err
		}
		if err := location.stop(ctx, out); err != nil {
			return err
		}
		for _, role := range launchdRoles {
			if err := os.Remove(location.plist(role)); err != nil && !os.IsNotExist(err) {
				return err
			}
		}
		return os.Remove(manifestPath(location.home))
	case "status":
		for _, role := range launchdRoles {
			if err := nativeCommand(ctx, out, "launchctl", "print", location.target(role)); err != nil {
				return err
			}
		}
		if !cfg.healthy(ctx) {
			return fmt.Errorf("services are not healthy")
		}
		_, err := fmt.Fprintln(out, "Engine and dashboard are healthy")
		return err
	case "logs":
		return cfg.logs(out)
	default:
		return fmt.Errorf("unknown service action %q", action)
	}
}

// System daemons run as the invoking non-root administrator (or a nominated
// existing account). The service home and manifest remain root controlled.
func prepareDaemonOwner(cfg nativeConfig) (string, error) {
	name := os.Getenv("SSDISKDB_SERVICE_USER")
	if name == "" {
		name = os.Getenv("SUDO_USER")
	}
	if name == "" || name == "root" {
		return "", fmt.Errorf("install a LaunchDaemon with sudo from a non-root account, or set SSDISKDB_SERVICE_USER")
	}
	account, err := user.Lookup(name)
	if err != nil {
		return "", err
	}
	uid, uidErr := strconv.Atoi(account.Uid)
	gid, gidErr := strconv.Atoi(account.Gid)
	if uidErr != nil || gidErr != nil || uid <= 0 {
		return "", fmt.Errorf("invalid daemon service account")
	}
	info, err := os.Lstat(cfg.Home)
	if err != nil {
		return "", err
	}
	if !info.IsDir() || info.Sys().(*syscall.Stat_t).Uid != 0 {
		return "", fmt.Errorf("daemon service home must be a root-owned directory")
	}
	if err := os.Chown(cfg.Home, 0, gid); err != nil {
		return "", err
	}
	if err := os.Chmod(cfg.Home, 0750); err != nil {
		return "", err
	}
	for _, dir := range []string{cfg.dataDir(), cfg.dashboardDir(), filepath.Join(cfg.Home, "logs")} {
		info, err := os.Lstat(dir)
		if err != nil {
			return "", err
		}
		if !info.IsDir() {
			return "", fmt.Errorf("not a service directory: %s", dir)
		}
		if info.Sys().(*syscall.Stat_t).Uid == uint32(uid) {
			continue
		}
		entries, err := os.ReadDir(dir)
		if err != nil {
			return "", err
		}
		if len(entries) > 0 || info.Sys().(*syscall.Stat_t).Uid != 0 {
			return "", fmt.Errorf("refusing to change ownership of existing service data in %s", dir)
		}
		if err := os.Chown(dir, uid, gid); err != nil {
			return "", err
		}
	}
	// The engine reads config.toml (Redis port and password) as the service
	// account. It was written by root with mode 0600, so hand it to that
	// account; group access would expose the password to the whole group
	// (staff on macOS).
	if info, err := os.Lstat(cfg.configPath()); err == nil {
		if !info.Mode().IsRegular() {
			return "", fmt.Errorf("not a regular file: %s", cfg.configPath())
		}
		if err := os.Chown(cfg.configPath(), uid, gid); err != nil {
			return "", err
		}
		if err := os.Chmod(cfg.configPath(), 0600); err != nil {
			return "", err
		}
	} else if !os.IsNotExist(err) {
		return "", err
	}
	return account.Username, nil
}

func (l launchdService) register(cfg nativeConfig) error {
	if err := l.checkPlists(); err != nil {
		return err
	}
	if err := os.MkdirAll(l.directory, 0755); err != nil {
		return err
	}
	for _, role := range launchdRoles {
		path := l.plist(role)
		if _, err := os.Lstat(path); err == nil {
			continue
		} else if !os.IsNotExist(err) {
			return err
		}
		binary, args := cfg.Server, cfg.serverArgs()
		if role == "dashboard" {
			binary, args = cfg.Dashboard, cfg.dashboardArgs()
		}
		data := l.renderPlist(role, binary, args, cfg.logPath(role))
		f, err := os.CreateTemp(l.directory, ".ssdiskdb-*.plist")
		if err != nil {
			return err
		}
		_, err = f.WriteString(data)
		if err == nil {
			err = f.Chmod(0644)
		}
		if closeErr := f.Close(); err == nil {
			err = closeErr
		}
		if err == nil {
			err = os.Rename(f.Name(), path)
		}
		_ = os.Remove(f.Name())
		if err != nil {
			return err
		}
	}
	return nil
}

func (l launchdService) checkPlists() error {
	for _, role := range launchdRoles {
		path := l.plist(role)
		info, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("not a managed SSDiskDB plist: %s", path)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !strings.Contains(string(data), "<!-- Managed by SSDiskDB -->") {
			return fmt.Errorf("not a managed SSDiskDB plist: %s", path)
		}
	}
	return nil
}

func (l launchdService) renderPlist(role, binary string, args []string, log string) string {
	var arguments strings.Builder
	for _, arg := range append([]string{binary}, args...) {
		fmt.Fprintf(&arguments, "<string>%s</string>\n", xmlText(arg))
	}
	account := ""
	if l.user != "" {
		account = "<key>UserName</key><string>" + xmlText(l.user) + "</string>"
	}
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Managed by SSDiskDB -->
<plist version="1.0"><dict>
<key>Label</key><string>%s</string>
<key>ProgramArguments</key><array>%s</array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>2</integer>
<key>Umask</key><integer>63</integer>
<key>ProcessType</key><string>Background</string>
<key>StandardOutPath</key><string>%s</string>
<key>StandardErrorPath</key><string>%s</string>
%s
</dict></plist>`, xmlText(l.label(role)), arguments.String(), xmlText(log), xmlText(log), account)
}

func (l launchdService) loaded(ctx context.Context, role string) bool {
	return exec.CommandContext(ctx, "launchctl", "print", l.target(role)).Run() == nil
}

func (l launchdService) start(ctx context.Context, out io.Writer, cfg nativeConfig) error {
	if err := l.checkPlists(); err != nil {
		return err
	}
	if l.loaded(ctx, "server") && l.loaded(ctx, "dashboard") {
		return cfg.waitHealthy(ctx, out)
	}
	// If only half the stack is loaded, stop it before checking all listeners.
	if err := l.stop(ctx, io.Discard); err != nil {
		return err
	}
	if err := cfg.checkPorts(); err != nil {
		return err
	}
	for _, role := range launchdRoles {
		if err := nativeCommand(ctx, out, "launchctl", "enable", l.target(role)); err != nil {
			return err
		}
		if err := nativeCommand(ctx, out, "launchctl", "bootstrap", l.domain, l.plist(role)); err != nil {
			_ = l.stop(ctx, io.Discard)
			return err
		}
	}
	return cfg.waitHealthy(ctx, out)
}

func (l launchdService) stop(ctx context.Context, out io.Writer) error {
	if err := l.checkPlists(); err != nil {
		return err
	}
	for _, role := range []string{"dashboard", "server"} {
		if l.loaded(ctx, role) {
			if err := nativeCommand(ctx, out, "launchctl", "bootout", l.target(role)); err != nil {
				return err
			}
		}
	}
	return nil
}
