package main

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/service"
	"github.com/spf13/cobra"
)

// The install layout of plan G.8, made by install.sh:
//
//	<root>/<version>/bin/{ssdiskdb,ssdiskdb-server,ssdiskdb-dashboard}
//	<root>/current -> <version>          the active version
//	<root>/previous                      the version `self rollback` returns to
//	<bin dir>/<command> -> <root>/current/bin/<command>
//
// <root> is /opt/ssdiskdb (root, links in /usr/local/bin) or ~/.ssdiskdb
// (a user, links in ~/.local/bin). Data folders (data, dashboard, backups,
// logs, /var/lib/ssdiskdb) are never touched, except by uninstall --purge-data --yes.

const defaultReleases = "https://github.com/manojgowdain/ssdiskdb/releases"

var commandNames = []string{"ssdiskdb", "ssdiskdb-server", "ssdiskdb-dashboard"}

var versionName = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$`)

type layout struct{ root, binDir string }

// kind is the archive this install comes from: with the server, or the CLI alone
// (install.sh --cli).
func (l layout) kind() (prefix string, programs []string) {
	if l.current() != "" && !fileExists(filepath.Join(l.root, "current", "bin", "ssdiskdb-server")) {
		return "ssdiskdb-cli-", commandNames[:1]
	}
	return "ssdiskdb-", commandNames
}

// findLayout is --install-root, SSDISKDB_INSTALL_ROOT, or the install this
// binary runs from; tests replace executable.
var executable = os.Executable

func findLayout(cmd *cobra.Command) (layout, error) {
	if runtime.GOOS == "windows" {
		return layout{}, errors.New("self commands are not available on Windows yet: run install.ps1 again to update, or remove %LOCALAPPDATA%\\ssdiskdb to uninstall")
	}
	root, _ := cmd.Flags().GetString("install-root")
	if root == "" {
		root = os.Getenv("SSDISKDB_INSTALL_ROOT")
	}
	if root == "" {
		exe, err := executable()
		if err == nil {
			exe, err = filepath.EvalSymlinks(exe)
		}
		if err != nil {
			return layout{}, err
		}
		// <root>/<version>/bin/ssdiskdb
		candidate := filepath.Dir(filepath.Dir(filepath.Dir(exe)))
		if _, err := os.Lstat(filepath.Join(candidate, "current")); err != nil {
			return layout{}, fmt.Errorf("this ssdiskdb (%s) is not part of an install made by install.sh (no %s). Installed with apt, dnf or Homebrew? Update or remove it with that; otherwise pass --install-root <folder>", exe, filepath.Join(candidate, "current"))
		}
		root = candidate
	}
	root, err := filepath.Abs(root)
	if err != nil {
		return layout{}, err
	}
	bin, _ := cmd.Flags().GetString("bin-dir")
	if bin == "" {
		bin = os.Getenv("SSDISKDB_BIN_DIR")
	}
	if bin == "" {
		if root == "/opt/ssdiskdb" {
			bin = "/usr/local/bin"
		} else if home, err := os.UserHomeDir(); err == nil {
			bin = filepath.Join(home, ".local", "bin")
		}
	}
	return layout{root: root, binDir: bin}, nil
}

// current is the active version ("" when none).
func (l layout) current() string {
	target, err := os.Readlink(filepath.Join(l.root, "current"))
	if err != nil {
		return ""
	}
	return filepath.Base(target)
}

func (l layout) previous() string {
	data, err := os.ReadFile(filepath.Join(l.root, "previous"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

// activate points current at v (atomically), remembers the old version and
// makes sure the command links exist.
func (l layout) activate(v string, out io.Writer) error {
	old := l.current()
	_, programs := l.kind()
	tmp := filepath.Join(l.root, ".current.tmp")
	_ = os.Remove(tmp)
	if err := os.Symlink(v, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(l.root, "current")); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if old != "" && old != v {
		if err := os.WriteFile(filepath.Join(l.root, "previous"), []byte(old+"\n"), 0o644); err != nil {
			return err
		}
	}
	if l.binDir == "" {
		return nil
	}
	if err := os.MkdirAll(l.binDir, 0o755); err != nil {
		return err
	}
	for _, name := range programs {
		link := filepath.Join(l.binDir, name)
		want := filepath.Join(l.root, "current", "bin", name)
		if got, err := os.Readlink(link); err == nil {
			if got == want {
				continue
			}
			if !strings.HasPrefix(got, l.root+string(filepath.Separator)) {
				_, _ = fmt.Fprintf(out, "Left %s alone: it points at %s, outside %s.\n", link, got, l.root)
				continue
			}
			_ = os.Remove(link)
		} else if _, err := os.Lstat(link); err == nil {
			_, _ = fmt.Fprintf(out, "Left %s alone: it is not a link made by the installer.\n", link)
			continue
		}
		if err := os.Symlink(want, link); err != nil {
			return err
		}
	}
	return nil
}

// releases is SSDISKDB_RELEASE_URL (a mirror, or a test server) or GitHub.
func releases() string {
	if base := os.Getenv("SSDISKDB_RELEASE_URL"); base != "" {
		return strings.TrimRight(base, "/")
	}
	return defaultReleases
}

func bundleSuffix() string {
	arch := map[string]string{"amd64": "x86_64", "arm64": "aarch64"}[runtime.GOARCH]
	if arch == "" {
		arch = runtime.GOARCH
	}
	return fmt.Sprintf("-%s-%s.tar.gz", runtime.GOOS, arch)
}

var httpClient = &http.Client{Timeout: 10 * time.Minute}

func fetch(url string, w io.Writer) error {
	resp, err := httpClient.Get(url)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: HTTP %d", url, resp.StatusCode)
	}
	_, err = io.Copy(w, resp.Body)
	return err
}

// checksums reads a SHA256SUMS file: "<hex>  <file name>" per line.
func checksums(text string) map[string]string {
	sums := map[string]string{}
	sc := bufio.NewScanner(strings.NewReader(text))
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) == 2 {
			sums[strings.TrimPrefix(fields[1], "*")] = strings.ToLower(fields[0])
		}
	}
	return sums
}

// extract unpacks a bundle into dir, dropping its top folder. Only regular
// files and folders are accepted, and nothing may land outside dir.
func extract(bundle, dir string) error {
	f, err := os.Open(bundle)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		name := filepath.FromSlash(h.Name)
		if _, rest, ok := strings.Cut(filepath.ToSlash(name), "/"); ok {
			name = filepath.FromSlash(rest)
		} else {
			continue // the top folder itself
		}
		if name == "" {
			continue
		}
		dest := filepath.Join(dir, name)
		if !strings.HasPrefix(dest, dir+string(filepath.Separator)) {
			return fmt.Errorf("bundle entry %q leaves the install folder", h.Name)
		}
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(dest, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
				return err
			}
			out, err := os.OpenFile(dest, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, os.FileMode(h.Mode&0o755)|0o644)
			if err != nil {
				return err
			}
			_, err = io.Copy(out, io.LimitReader(tr, 1<<31))
			if cerr := out.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return err
			}
		default:
			return fmt.Errorf("bundle entry %q is not a regular file or folder", h.Name)
		}
	}
}

// install downloads, verifies and unpacks version v (latest when empty) and returns it.
func (l layout) install(v string, out io.Writer) (string, error) {
	base := releases()
	sumsURL := base + "/latest/download/SHA256SUMS"
	if v != "" {
		sumsURL = fmt.Sprintf("%s/download/v%s/SHA256SUMS", base, v)
	}
	var sumsText strings.Builder
	if err := fetch(sumsURL, &sumsText); err != nil {
		return "", fmt.Errorf("cannot download the release checksums: %w", err)
	}
	sums := checksums(sumsText.String())
	name := ""
	prefix, programs := l.kind()
	for file := range sums {
		if strings.HasPrefix(file, prefix) && strings.HasSuffix(file, bundleSuffix()) {
			found := strings.TrimSuffix(strings.TrimPrefix(file, prefix), bundleSuffix())
			// Not a version: the CLI's archive also starts with "ssdiskdb-".
			if versionName.MatchString(found) && (v == "" || found == v) {
				name, v = file, found
			}
		}
	}
	if name == "" {
		return "", fmt.Errorf("the release has no bundle for this platform (*%s)", bundleSuffix())
	}
	if !versionName.MatchString(v) {
		return "", fmt.Errorf("unexpected release version %q", v)
	}
	dest := filepath.Join(l.root, v)
	if _, err := os.Stat(filepath.Join(dest, "VERSION")); err == nil {
		return v, nil // already unpacked (an earlier update or a rollback)
	}
	tmp, err := os.MkdirTemp(l.root, ".download-")
	if err != nil {
		return "", err
	}
	defer func() { _ = os.RemoveAll(tmp) }()
	bundle := filepath.Join(tmp, name)
	f, err := os.Create(bundle)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	_, _ = fmt.Fprintf(out, "Downloading %s...\n", name)
	err = fetch(fmt.Sprintf("%s/download/v%s/%s", base, v, name), io.MultiWriter(f, h))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return "", fmt.Errorf("cannot download %s: %w", name, err)
	}
	if got := hex.EncodeToString(h.Sum(nil)); got != sums[name] {
		return "", fmt.Errorf("checksum mismatch for %s (expected %s, got %s): nothing was installed", name, sums[name], got)
	}
	unpacked := filepath.Join(tmp, "unpacked")
	if err := extract(bundle, unpacked); err != nil {
		return "", fmt.Errorf("cannot unpack %s: %w; nothing was installed", name, err)
	}
	got, err := os.ReadFile(filepath.Join(unpacked, "VERSION"))
	if err != nil || strings.TrimSpace(string(got)) != v {
		return "", fmt.Errorf("%s does not contain version %s: nothing was installed", name, v)
	}
	for _, cmd := range programs {
		if _, err := os.Stat(filepath.Join(unpacked, "bin", cmd)); err != nil {
			return "", fmt.Errorf("%s has no bin/%s: nothing was installed", name, cmd)
		}
	}
	if err := os.Rename(unpacked, dest); err != nil {
		return "", err
	}
	return v, nil
}

// unitInstalled reports a system-wide SSDiskDB service (Linux, systemd).
var unitInstalled = func() bool {
	_, err := os.Stat("/etc/systemd/system/ssdiskdb-server.service")
	return runtime.GOOS == "linux" && err == nil
}

func selfCommand(w io.Writer) *cobra.Command {
	parent := &cobra.Command{Use: "self", Short: "Update, roll back or uninstall this SSDiskDB install", Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			return errors.New("subcommand 'update', 'rollback' or 'uninstall' is required. See: ssdiskdb self --help")
		}}
	parent.PersistentFlags().String("install-root", "", "install folder (default: the one this binary runs from; or SSDISKDB_INSTALL_ROOT)")
	parent.PersistentFlags().String("bin-dir", "", "folder with the command links (default /usr/local/bin for /opt/ssdiskdb, else ~/.local/bin; or SSDISKDB_BIN_DIR)")

	update := &cobra.Command{Use: "update [--version <x.y.z>]", Short: "Install another release (the latest by default) and make it current", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			l, err := findLayout(cmd)
			if err != nil {
				return err
			}
			want, _ := cmd.Flags().GetString("version")
			if want != "" && !versionName.MatchString(strings.TrimPrefix(want, "v")) {
				return fmt.Errorf("--version must look like 1.0.0 or 1.0.0-rc2, not %q", want)
			}
			want = strings.TrimPrefix(want, "v")
			old := l.current()
			if want != "" && want == old {
				_, err := fmt.Fprintf(cmd.OutOrStdout(), "SSDiskDB %s is already the current version.\n", old)
				return err
			}
			v, err := l.install(want, cmd.OutOrStdout())
			if err != nil {
				return err
			}
			if v == old {
				_, err := fmt.Fprintf(cmd.OutOrStdout(), "SSDiskDB %s is already the latest version.\n", old)
				return err
			}
			if err := l.activate(v, cmd.OutOrStdout()); err != nil {
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Updated SSDiskDB %s -> %s (%s).\nRestart running servers to use it (ssdiskdb service stop, then ssdiskdb service start). To go back: ssdiskdb self rollback\n", orNone(old), v, filepath.Join(l.root, v))
			return err
		}}
	update.Flags().String("version", "", "release to install, for example 1.0.0 (default: the latest)")

	rollback := &cobra.Command{Use: "rollback", Short: "Make the previous version current again", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			l, err := findLayout(cmd)
			if err != nil {
				return err
			}
			prev, cur := l.previous(), l.current()
			if prev == "" || prev == cur {
				return errors.New("there is no previous version to roll back to")
			}
			if _, err := os.Stat(filepath.Join(l.root, prev, "bin", "ssdiskdb")); err != nil {
				return fmt.Errorf("the previous version %s is no longer in %s", prev, l.root)
			}
			if err := l.activate(prev, cmd.OutOrStdout()); err != nil {
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Rolled back SSDiskDB %s -> %s.\nRestart running servers to use it (ssdiskdb service stop, then ssdiskdb service start).\n", orNone(cur), prev)
			return err
		}}

	uninstall := &cobra.Command{Use: "uninstall --yes [--purge-data]", Short: "Remove the binaries, links and service (data stays unless --purge-data)", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			l, err := findLayout(cmd)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			purge, _ := cmd.Flags().GetBool("purge-data")
			if !yes {
				what := "the SSDiskDB binaries in " + l.root + " and their links (data stays)"
				if purge {
					what = "SSDiskDB and ALL ITS DATA in " + l.root
				}
				return fmt.Errorf("this removes %s; add --yes to confirm", what)
			}
			out := cmd.OutOrStdout()
			if unitInstalled() {
				if err := service.Run(context.Background(), w, "uninstall", ""); err != nil {
					return fmt.Errorf("could not remove the service (nothing else was removed): %w", err)
				}
			}
			for _, name := range commandNames {
				link := filepath.Join(l.binDir, name)
				if got, err := os.Readlink(link); err == nil && strings.HasPrefix(got, l.root+string(filepath.Separator)) {
					if err := os.Remove(link); err != nil {
						return err
					}
				}
			}
			entries, err := os.ReadDir(l.root)
			if err != nil {
				return err
			}
			for _, e := range entries {
				name := e.Name()
				if name == "current" || name == "previous" || name == ".current.tmp" || strings.HasPrefix(name, ".download-") ||
					(e.IsDir() && versionName.MatchString(name) && fileExists(filepath.Join(l.root, name, "VERSION"))) {
					if err := os.RemoveAll(filepath.Join(l.root, name)); err != nil {
						return err
					}
				}
			}
			if purge {
				for _, dir := range purgeTargets(l) {
					if err := os.RemoveAll(dir); err != nil {
						return err
					}
					_, _ = fmt.Fprintf(out, "Deleted %s.\n", dir)
				}
				_, err = fmt.Fprintln(out, "SSDiskDB and its data were removed.")
				return err
			}
			_, err = fmt.Fprintf(out, "SSDiskDB was uninstalled. Data was kept in %s (remove it with: ssdiskdb self uninstall --purge-data --yes, before uninstalling, or by hand).\n", l.root)
			return err
		}}
	uninstall.Flags().Bool("yes", false, "confirm")
	uninstall.Flags().Bool("purge-data", false, "also delete the data, dashboard accounts, backups and logs")

	parent.AddCommand(update, rollback, uninstall)
	return parent
}

// purgeTargets are the folders --purge-data deletes: the whole install root
// (for a user install it also holds data, dashboard, backups and logs) and,
// for a system install, the service's data and configuration.
func purgeTargets(l layout) []string {
	targets := []string{l.root}
	if l.root == "/opt/ssdiskdb" {
		targets = append(targets, "/var/lib/ssdiskdb", "/etc/ssdiskdb")
	}
	return targets
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func orNone(v string) string {
	if v == "" {
		return "(none)"
	}
	return v
}
