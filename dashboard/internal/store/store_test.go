package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
	"testing/fstest"
)

var wantTables = []string{"admin_account", "audit_log", "schema_migrations", "sessions", "settings", "subaccounts"}

func tables(t *testing.T, s *Store) []string {
	t.Helper()
	rows, err := s.DB().Query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rows.Close() }()
	var names []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		names = append(names, n)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return names
}

func open(t *testing.T) (*Store, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "dash")
	s, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s, dir
}

func TestOpenCreatesSchemaInWAL(t *testing.T) {
	ctx := context.Background()
	s, dir := open(t)

	if got := tables(t, s); !reflect.DeepEqual(got, wantTables) {
		t.Fatalf("tables = %v, want %v", got, wantTables)
	}
	if v, err := s.Version(ctx); err != nil || v != Latest() {
		t.Fatalf("Version = %d, %v; want %d", v, err, Latest())
	}
	if mode, err := s.JournalMode(ctx); err != nil || mode != "wal" {
		t.Fatalf("journal_mode = %q, %v; want wal", mode, err)
	}
	var fk int
	if err := s.DB().QueryRow("PRAGMA foreign_keys").Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("foreign_keys = %d, %v", fk, err)
	}
	if s.Path() != filepath.Join(dir, FileName) {
		t.Fatalf("Path = %q", s.Path())
	}
	if runtime.GOOS != "windows" {
		for path, want := range map[string]os.FileMode{dir: 0o700, s.Path(): 0o600} {
			fi, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			if got := fi.Mode().Perm(); got != want {
				t.Errorf("%s mode = %o, want %o", path, got, want)
			}
		}
	}
}

// TestMigrateUpDownUp is step 7.2's Check: the schema goes up, all the way
// down, and up again, and ends identical.
func TestMigrateUpDownUp(t *testing.T) {
	ctx := context.Background()
	s, _ := open(t)
	schema := func() []string {
		rows, err := s.DB().Query("SELECT type || ' ' || name || ' ' || COALESCE(sql, '') FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY type, name")
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = rows.Close() }()
		var out []string
		for rows.Next() {
			var line string
			if err := rows.Scan(&line); err != nil {
				t.Fatal(err)
			}
			out = append(out, line)
		}
		return out
	}
	up := schema()

	done, err := s.Migrate(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(done) != Latest() || done[0] != -Latest() {
		t.Fatalf("down applied %v", done)
	}
	if got := tables(t, s); !reflect.DeepEqual(got, []string{"schema_migrations"}) {
		t.Fatalf("after down: tables = %v", got)
	}
	if v, _ := s.Version(ctx); v != 0 {
		t.Fatalf("after down: version %d", v)
	}

	if done, err = s.Migrate(ctx, Latest()); err != nil || len(done) != Latest() || done[0] != 1 {
		t.Fatalf("up again: %v, %v", done, err)
	}
	if got := schema(); !reflect.DeepEqual(got, up) {
		t.Fatalf("schema after up/down/up differs:\n%v\nwant\n%v", got, up)
	}

	// Already at the target: nothing to do.
	if done, err = s.Migrate(ctx, Latest()); err != nil || len(done) != 0 {
		t.Fatalf("no-op migrate: %v, %v", done, err)
	}
}

func TestReopenKeepsData(t *testing.T) {
	ctx := context.Background()
	s, dir := open(t)
	if _, err := s.DB().Exec("INSERT INTO settings (key, value, updated_at) VALUES ('connection', '{}', 1)"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2, err := Open(ctx, dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s2.Close() }()
	var v string
	if err := s2.DB().QueryRow("SELECT value FROM settings WHERE key = 'connection'").Scan(&v); err != nil || v != "{}" {
		t.Fatalf("setting after reopen = %q, %v", v, err)
	}
	var n int
	if err := s2.DB().QueryRow("SELECT COUNT(*) FROM schema_migrations").Scan(&n); err != nil || n != Latest() {
		t.Fatalf("schema_migrations rows = %d, %v", n, err)
	}
}

func TestConstraintsMatch05(t *testing.T) {
	s, _ := open(t)
	bad := []string{
		"INSERT INTO admin_account (id, username, password_hash, updated_at) VALUES (2, 'a', 'h', 1)",
		"INSERT INTO subaccounts (username, password_hash, role, created_at) VALUES ('a', 'h', 'admin', 1)",
		"INSERT INTO sessions (token_hash, username, role, created_at, expires_at) VALUES ('t', 'a', 'root', 1, 2)",
	}
	for _, q := range bad {
		if _, err := s.DB().Exec(q); err == nil {
			t.Errorf("accepted: %s", q)
		}
	}
	if _, err := s.DB().Exec("INSERT INTO admin_account (id, username, password_hash, updated_at) VALUES (1, 'admin', 'scrypt$…', 1)"); err != nil {
		t.Fatal(err)
	}
}

func TestNewerSchemaIsRefused(t *testing.T) {
	ctx := context.Background()
	s, _ := open(t)
	if _, err := s.DB().Exec("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', 1)", Latest()+1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Migrate(ctx, Latest()); !errors.Is(err, ErrNewerSchema) {
		t.Fatalf("Migrate on a newer file = %v, want ErrNewerSchema", err)
	}
	if _, err := s.Migrate(ctx, Latest()+5); err == nil {
		t.Fatal("unknown target accepted")
	}
}

func TestFailedMigrationRollsBack(t *testing.T) {
	ctx := context.Background()
	s, _ := open(t)
	saved := migrations
	t.Cleanup(func() { migrations = saved })
	migrations = append(append([]Migration{}, saved...), Migration{
		Version: Latest() + 1, Name: "broken",
		Up:   "CREATE TABLE half_done (x INTEGER); THIS IS NOT SQL;",
		Down: "DROP TABLE half_done;",
	})
	if _, err := s.Migrate(ctx, Latest()); err == nil {
		t.Fatal("broken migration applied")
	}
	if v, _ := s.Version(ctx); v != len(saved) {
		t.Fatalf("version after failure = %d, want %d", v, len(saved))
	}
	for _, name := range tables(t, s) {
		if name == "half_done" {
			t.Fatal("failed migration left a table behind")
		}
	}
}

func TestMigrationFilesAreChecked(t *testing.T) {
	cases := map[string]fstest.MapFS{
		"missing down": {"migrations/0001_a.up.sql": {Data: []byte("x")}},
		"bad name":     {"migrations/1_a.up.sql": {Data: []byte("x")}},
		"gap": {
			"migrations/0001_a.up.sql": {Data: []byte("x")}, "migrations/0001_a.down.sql": {Data: []byte("x")},
			"migrations/0003_c.up.sql": {Data: []byte("x")}, "migrations/0003_c.down.sql": {Data: []byte("x")},
		},
		"two names": {"migrations/0001_a.up.sql": {Data: []byte("x")}, "migrations/0001_b.down.sql": {Data: []byte("x")}},
	}
	for name, fsys := range cases {
		if _, err := loadMigrations(fsys); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if ms, err := loadMigrations(migrationFiles); err != nil || len(ms) != Latest() {
		t.Fatalf("embedded migrations: %d, %v", len(ms), err)
	}
}
