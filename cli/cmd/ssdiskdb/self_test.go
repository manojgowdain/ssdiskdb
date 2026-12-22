package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// bundle builds ssdiskdb-<v>-<os>-<arch>.tar.gz in memory.
func bundle(t *testing.T, v string, extra map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	top := "ssdiskdb-" + v + strings.TrimSuffix(bundleSuffix(), ".tar.gz") + "/"
	files := map[string]string{"VERSION": v + "\n"}
	for _, c := range commandNames {
		files["bin/"+c] = "#!/bin/sh\necho " + c + " " + v + "\n"
	}
	for k, val := range extra {
		files[k] = val
	}
	_ = tw.WriteHeader(&tar.Header{Name: top, Typeflag: tar.TypeDir, Mode: 0o755})
	for name, body := range files {
		_ = tw.WriteHeader(&tar.Header{Name: top + name, Typeflag: tar.TypeReg, Mode: 0o755, Size: int64(len(body))})
		_, _ = tw.Write([]byte(body))
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

// releaseServer serves /download/v<v>/… and /latest/download/… for the given bundles.
func releaseServer(t *testing.T, latest string, bundles map[string][]byte, badSum map[string]bool) {
	t.Helper()
	mux := http.NewServeMux()
	for v, data := range bundles {
		name := "ssdiskdb-" + v + bundleSuffix()
		sum := sha256.Sum256(data)
		hexSum := hex.EncodeToString(sum[:])
		if badSum[v] {
			hexSum = strings.Repeat("0", 64)
		}
		sums := fmt.Sprintf("%s  %s\n", hexSum, name)
		data := data
		mux.HandleFunc("/download/v"+v+"/"+name, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write(data) })
		mux.HandleFunc("/download/v"+v+"/SHA256SUMS", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(sums)) })
		if v == latest {
			mux.HandleFunc("/latest/download/SHA256SUMS", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(sums)) })
		}
	}
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	t.Setenv("SSDISKDB_RELEASE_URL", srv.URL)
}

// installed lays out <root>/<v> with current and links, as install.sh does.
func installed(t *testing.T, v string) (root, bin string) {
	t.Helper()
	root, bin = filepath.Join(t.TempDir(), "ssdiskdb"), filepath.Join(t.TempDir(), "bin")
	for _, d := range []string{filepath.Join(root, v, "bin"), filepath.Join(root, "data"), bin} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	_ = os.WriteFile(filepath.Join(root, v, "VERSION"), []byte(v+"\n"), 0o644)
	for _, c := range commandNames {
		_ = os.WriteFile(filepath.Join(root, v, "bin", c), []byte("#!/bin/sh\n"), 0o755)
		_ = os.Symlink(filepath.Join(root, "current", "bin", c), filepath.Join(bin, c))
	}
	_ = os.Symlink(v, filepath.Join(root, "current"))
	_ = os.WriteFile(filepath.Join(root, "data", "keep.ldb"), []byte("data"), 0o600)
	t.Setenv("SSDISKDB_INSTALL_ROOT", root)
	t.Setenv("SSDISKDB_BIN_DIR", bin)
	return root, bin
}

func TestSelfUpdateRollbackUninstall(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("self commands are Linux and macOS only")
	}
	root, bin := installed(t, "1.0.0-rc1")
	releaseServer(t, "1.0.0-rc2", map[string][]byte{"1.0.0-rc2": bundle(t, "1.0.0-rc2", nil), "1.0.0-rc3": bundle(t, "1.0.0-rc3", nil)}, map[string]bool{"1.0.0-rc3": true})

	out, err := runCLI(t, "", "self", "update")
	if err != nil || !strings.Contains(out, "Updated SSDiskDB 1.0.0-rc1 -> 1.0.0-rc2") {
		t.Fatalf("update to latest = %q, %v", out, err)
	}
	if got, _ := os.Readlink(filepath.Join(root, "current")); got != "1.0.0-rc2" {
		t.Fatalf("current -> %q", got)
	}
	if body, _ := os.ReadFile(filepath.Join(bin, "ssdiskdb-server")); !strings.Contains(string(body), "ssdiskdb-server 1.0.0-rc2") {
		t.Fatalf("link reaches %q", body)
	}
	if out, _ := runCLI(t, "", "self", "update"); !strings.Contains(out, "already the latest version") {
		t.Fatalf("second update = %q", out)
	}
	if _, err := runCLI(t, "", "self", "update", "--version", "1.0.0-rc3"); err == nil || !strings.Contains(err.Error(), "checksum mismatch") {
		t.Fatalf("bad checksum: %v", err)
	}
	if fileExists(filepath.Join(root, "1.0.0-rc3")) || cur(root) != "1.0.0-rc2" {
		t.Fatal("a bad download must install nothing")
	}
	if _, err := runCLI(t, "", "self", "update", "--version", "../x"); err == nil {
		t.Fatal("bad version accepted")
	}
	out, err = runCLI(t, "", "self", "rollback")
	if err != nil || !strings.Contains(out, "Rolled back SSDiskDB 1.0.0-rc2 -> 1.0.0-rc1") || cur(root) != "1.0.0-rc1" {
		t.Fatalf("rollback = %q, %v", out, err)
	}
	out, err = runCLI(t, "", "self", "update", "--version", "1.0.0-rc2")
	if err != nil || !strings.Contains(out, "-> 1.0.0-rc2") || strings.Contains(out, "Downloading") {
		t.Fatalf("update to an unpacked version must not download: %q, %v", out, err)
	}
	if _, err := runCLI(t, "", "self", "uninstall"); err == nil || !strings.Contains(err.Error(), "add --yes") {
		t.Fatalf("uninstall without --yes: %v", err)
	}
	unitInstalled = func() bool { return false }
	out, err = runCLI(t, "", "self", "uninstall", "--yes")
	if err != nil || !strings.Contains(out, "Data was kept") {
		t.Fatalf("uninstall = %q, %v", out, err)
	}
	for _, gone := range []string{filepath.Join(root, "1.0.0-rc1"), filepath.Join(root, "1.0.0-rc2"), filepath.Join(root, "current"), filepath.Join(bin, "ssdiskdb")} {
		if _, err := os.Lstat(gone); err == nil {
			t.Errorf("%s still there", gone)
		}
	}
	if !fileExists(filepath.Join(root, "data", "keep.ldb")) {
		t.Fatal("uninstall must keep data")
	}
}

func cur(root string) string { v, _ := os.Readlink(filepath.Join(root, "current")); return v }

func TestSelfPurgeAndRefusals(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("self commands are Linux and macOS only")
	}
	root, _ := installed(t, "1.0.0-rc1")
	releaseServer(t, "1.0.0-rc2", map[string][]byte{"1.0.0-rc2": bundle(t, "1.0.0-rc2", map[string]string{"../escape": "x"})}, nil)
	if _, err := runCLI(t, "", "self", "update"); err == nil || !strings.Contains(err.Error(), "leaves the install folder") {
		t.Fatalf("path traversal: %v", err)
	}
	if _, err := runCLI(t, "", "self", "rollback"); err == nil || !strings.Contains(err.Error(), "no previous version") {
		t.Fatalf("rollback without previous: %v", err)
	}
	if _, err := runCLI(t, "", "self", "uninstall", "--purge-data"); err == nil || !strings.Contains(err.Error(), "ALL ITS DATA") {
		t.Fatalf("purge without --yes: %v", err)
	}
	unitInstalled = func() bool { return false }
	if out, err := runCLI(t, "", "self", "uninstall", "--purge-data", "--yes"); err != nil || !strings.Contains(out, "and its data were removed") {
		t.Fatalf("purge = %q, %v", out, err)
	}
	if fileExists(root) {
		t.Fatal("purge leaves the install root")
	}
	t.Setenv("SSDISKDB_INSTALL_ROOT", "")
	loose := filepath.Join(t.TempDir(), "ssdiskdb")
	_ = os.WriteFile(loose, []byte("#!/bin/sh\n"), 0o755)
	executable = func() (string, error) { return loose, nil }
	defer func() { executable = os.Executable }()
	if _, err := runCLI(t, "", "self", "rollback"); err == nil || !strings.Contains(err.Error(), "not part of an install made by install.sh") {
		t.Fatalf("not installed: %v", err)
	}
}
