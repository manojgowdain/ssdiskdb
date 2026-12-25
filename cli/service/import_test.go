package service

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestImportData(t *testing.T) {
	write := func(path, text string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	want := func(path, text string) {
		t.Helper()
		if got, err := os.ReadFile(path); err != nil || string(got) != text {
			t.Fatalf("%s: %q, %v", path, got, err)
		}
	}
	dir := t.TempDir()
	from, to := filepath.Join(dir, "old"), filepath.Join(dir, "home", "data")
	if err := os.MkdirAll(to, 0700); err != nil {
		t.Fatal(err)
	}
	if err := importData(io.Discard, "", to, nil); err != nil {
		t.Fatal(err)
	}
	write(filepath.Join(from, "LOCK"), "")
	if err := importData(io.Discard, from, to, nil); err == nil {
		t.Fatal("a folder without a database was accepted")
	}
	write(filepath.Join(from, "CURRENT"), "MANIFEST-1\n")
	write(filepath.Join(from, "tls", "cert.pem"), "cert")

	owned := 0
	if err := importData(io.Discard, from, to, func(string) error { owned++; return nil }); err != nil {
		t.Fatal(err)
	}
	want(filepath.Join(to, "CURRENT"), "MANIFEST-1\n")
	want(filepath.Join(to, "tls", "cert.pem"), "cert")
	want(filepath.Join(from, "CURRENT"), "MANIFEST-1\n")
	if _, err := os.Stat(filepath.Join(to, "LOCK")); !os.IsNotExist(err) {
		t.Fatal("LOCK was copied")
	}
	if owned != 4 { // the folder, CURRENT, tls, tls/cert.pem
		t.Fatalf("%d paths were handed over", owned)
	}

	// Data that is already there wins, and a folder is never copied onto itself.
	write(filepath.Join(to, "CURRENT"), "newer")
	if err := importData(io.Discard, from, to, nil); err != nil {
		t.Fatal(err)
	}
	want(filepath.Join(to, "CURRENT"), "newer")
	if err := importData(io.Discard, to, to, nil); err != nil {
		t.Fatal(err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "home", ".importing-*")); len(left) != 0 {
		t.Fatalf("left behind: %v", left)
	}
}
