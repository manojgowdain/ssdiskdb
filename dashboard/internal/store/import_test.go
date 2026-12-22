package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"testing"
)

// corpusFile is the 0.5 SQLite corpus (step 2.6). Tests never open it:
// they copy it first, and also check the committed file is unchanged.
func corpusFile(t *testing.T) string {
	t.Helper()
	_, here, _, _ := runtime.Caller(0)
	p := filepath.Join(filepath.Dir(here), "..", "..", "..", "conformance", "corpus", "sqlite", "v0.5-config.sqlite")
	if _, err := os.Stat(p); err != nil {
		t.Fatalf("corpus file: %v", err)
	}
	return p
}

func copyFile(t *testing.T, src, dst string) {
	t.Helper()
	b, err := os.ReadFile(src)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(dst, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func fileHash(t *testing.T, p string) [32]byte {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return sha256.Sum256(b)
}

// dirListing names every file in dir, to catch -wal/-shm files appearing
// next to the source.
func dirListing(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	return names
}

// engineCopy puts a copy of the corpus in its own folder, as an engine
// data folder would hold it.
func engineCopy(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "engine-data")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, "ssdiskdb-config.sqlite")
	copyFile(t, corpusFile(t), p)
	return p
}

// TestImportCorpus is step 7.3's Check: the source stays byte-identical,
// and the accounts and the connection setting arrive.
func TestImportCorpus(t *testing.T) {
	ctx := context.Background()
	corpusBefore := fileHash(t, corpusFile(t))
	src := engineCopy(t)
	srcBefore := fileHash(t, src)
	listingBefore := dirListing(t, filepath.Dir(src))
	dash := filepath.Join(t.TempDir(), "dashboard")

	s, res, err := OpenOrImport(ctx, dash, src)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	if fileHash(t, src) != srcBefore {
		t.Fatal("the engine's file changed")
	}
	if got := dirListing(t, filepath.Dir(src)); !equal(got, listingBefore) {
		t.Fatalf("files appeared next to the source: %v (before %v)", got, listingBefore)
	}
	if fileHash(t, corpusFile(t)) != corpusBefore {
		t.Fatal("the committed corpus file changed")
	}

	if !res.Imported || !res.Admin || res.Subaccounts != 2 || !res.Connection {
		t.Fatalf("result = %+v", res)
	}
	if res.Backup != filepath.Join(dash, BackupFileName) {
		t.Fatalf("backup path = %q", res.Backup)
	}

	// The accounts arrive exactly as stored by 0.5, hashes included (the
	// legacy SHA-256 one too; step 7.4 rehashes it on sign-in).
	want := readAccounts(t, src)
	got := readAccounts(t, s.Path())
	if !equal(got, want) || len(got) != 3 {
		t.Fatalf("accounts:\n got %v\nwant %v", got, want)
	}

	var conn string
	if err := s.DB().QueryRow("SELECT value FROM settings WHERE key = 'connection'").Scan(&conn); err != nil {
		t.Fatal(err)
	}
	var wantConn string
	withReadOnly(t, src, func(db *sql.DB) {
		if err := db.QueryRow("SELECT value FROM meta WHERE key = 'connection'").Scan(&wantConn); err != nil {
			t.Fatal(err)
		}
	})
	if conn != wantConn {
		t.Fatalf("connection = %q, want %q", conn, wantConn)
	}

	// Only the connection setting moves; backup-manager stays with the engine.
	var n int
	if err := s.DB().QueryRow("SELECT COUNT(*) FROM settings").Scan(&n); err != nil || n != 1 {
		t.Fatalf("settings rows = %d, %v", n, err)
	}
	if err := s.DB().QueryRow("SELECT COUNT(*) FROM sessions").Scan(&n); err != nil || n != 0 {
		t.Fatalf("sessions rows = %d, %v", n, err)
	}
	var action string
	if err := s.DB().QueryRow("SELECT action FROM audit_log").Scan(&action); err != nil || action != "import.v0.5" {
		t.Fatalf("audit_log = %q, %v", action, err)
	}

	// The backup is a full, readable copy of the source.
	if b := readAccounts(t, res.Backup); !equal(b, want) {
		t.Fatalf("backup accounts = %v", b)
	}
	// No temporary file left behind.
	for _, name := range dirListing(t, dash) {
		if filepath.Ext(name) == ".import-tmp" || bytes.Contains([]byte(name), []byte("import-tmp")) {
			t.Fatalf("leftover %s", name)
		}
	}
}

func TestImportRunsOnlyOnce(t *testing.T) {
	ctx := context.Background()
	src := engineCopy(t)
	dash := filepath.Join(t.TempDir(), "dashboard")
	s, res, err := OpenOrImport(ctx, dash, src)
	if err != nil || !res.Imported {
		t.Fatalf("first open: %+v, %v", res, err)
	}
	if _, err := s.DB().Exec("DELETE FROM subaccounts WHERE username = 'corpus-junior'"); err != nil {
		t.Fatal(err)
	}
	_ = s.Close()

	s, res, err = OpenOrImport(ctx, dash, src)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	if res.Imported {
		t.Fatal("imported again over an existing dashboard.sqlite")
	}
	var n int
	if err := s.DB().QueryRow("SELECT COUNT(*) FROM subaccounts").Scan(&n); err != nil || n != 1 {
		t.Fatalf("sub-accounts = %d, %v; a deleted account came back", n, err)
	}
}

func TestNoEngineFileStartsEmpty(t *testing.T) {
	ctx := context.Background()
	for name, engineDB := range map[string]string{
		"missing file": filepath.Join(t.TempDir(), "nope.sqlite"),
		"not set":      "",
	} {
		t.Run(name, func(t *testing.T) {
			dash := filepath.Join(t.TempDir(), "dashboard")
			s, res, err := OpenOrImport(ctx, dash, engineDB)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = s.Close() }()
			if res.Imported {
				t.Fatal("imported from nothing")
			}
			var n int
			if err := s.DB().QueryRow("SELECT COUNT(*) FROM admin_account").Scan(&n); err != nil || n != 0 {
				t.Fatalf("admin rows = %d, %v", n, err)
			}
			if _, err := os.Stat(filepath.Join(dash, BackupFileName)); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("a backup was written without a source")
			}
		})
	}
}

// An engine file at schema 2 (hashed API keys, step 13.1) has the same
// accounts, so it imports like schema 1.
func TestImportSchemaTwo(t *testing.T) {
	ctx := context.Background()
	src := filepath.Join(t.TempDir(), "ssdiskdb-config.sqlite")
	copyFile(t, corpusFile(t), src)
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(src))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("ALTER TABLE servers ADD COLUMN key_hash TEXT NOT NULL DEFAULT ''; ALTER TABLE servers ADD COLUMN key_hint TEXT NOT NULL DEFAULT ''; PRAGMA user_version = 2"); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	dash := filepath.Join(t.TempDir(), "dashboard")
	store, _, err := OpenOrImport(ctx, dash, src)
	if err != nil {
		t.Fatalf("import of schema 2: %v", err)
	}
	defer func() { _ = store.Close() }()
	var admins int
	if err := store.DB().QueryRowContext(ctx, "SELECT COUNT(*) FROM admin_account").Scan(&admins); err != nil || admins != 1 {
		t.Fatalf("admin accounts = %d, %v", admins, err)
	}
}

func TestUnsupportedSchemaIsRefused(t *testing.T) {
	ctx := context.Background()
	src := filepath.Join(t.TempDir(), "ssdiskdb-config.sqlite")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(src))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT); PRAGMA user_version = 3"); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	before := fileHash(t, src)

	dash := filepath.Join(t.TempDir(), "dashboard")
	if _, _, err := OpenOrImport(ctx, dash, src); !errors.Is(err, ErrUnsupportedSource) {
		t.Fatalf("err = %v, want ErrUnsupportedSource", err)
	}
	if _, err := os.Stat(filepath.Join(dash, FileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("dashboard.sqlite created from an unsupported source")
	}
	if fileHash(t, src) != before {
		t.Fatal("the unsupported source changed")
	}
}

// TestBrokenSourceLeavesNoDashboardFile: an import that fails part-way
// leaves no dashboard.sqlite, so the next start tries again.
func TestBrokenSourceLeavesNoDashboardFile(t *testing.T) {
	ctx := context.Background()
	src := filepath.Join(t.TempDir(), "ssdiskdb-config.sqlite")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(src))
	if err != nil {
		t.Fatal(err)
	}
	// Schema 1 by number, but a sub-account with a role 1.0 refuses.
	if _, err := db.Exec(`CREATE TABLE admin_account (id INTEGER PRIMARY KEY, username TEXT, password_hash TEXT, updated_at INTEGER);
		CREATE TABLE subaccounts (username TEXT PRIMARY KEY, password_hash TEXT, role TEXT, created_at INTEGER);
		CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
		INSERT INTO subaccounts VALUES ('x', 'h', 'root', 1);
		PRAGMA user_version = 1`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()

	dash := filepath.Join(t.TempDir(), "dashboard")
	if _, _, err := OpenOrImport(ctx, dash, src); err == nil {
		t.Fatal("imported a sub-account with role root")
	}
	for _, name := range dirListing(t, dash) {
		if name == FileName || bytes.Contains([]byte(name), []byte("import-tmp")) {
			t.Fatalf("left %s behind", name)
		}
	}
}

func withReadOnly(t *testing.T, path string, fn func(*sql.DB)) {
	t.Helper()
	db, err := openReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	fn(db)
}

// readAccounts lists "admin|user|hash|time" and "sub|user|hash|role|time".
func readAccounts(t *testing.T, path string) []string {
	t.Helper()
	var out []string
	withReadOnly(t, path, func(db *sql.DB) {
		var u, h string
		var at int64
		if err := db.QueryRow("SELECT username, password_hash, updated_at FROM admin_account").Scan(&u, &h, &at); err != nil {
			t.Fatal(err)
		}
		out = append(out, "admin|"+u+"|"+h+"|"+itoa(at))
		rows, err := db.Query("SELECT username, password_hash, role, created_at FROM subaccounts ORDER BY username")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = rows.Close() }()
		for rows.Next() {
			var role string
			if err := rows.Scan(&u, &h, &role, &at); err != nil {
				t.Fatal(err)
			}
			out = append(out, "sub|"+u+"|"+h+"|"+role+"|"+itoa(at))
		}
	})
	return out
}

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func equal(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
