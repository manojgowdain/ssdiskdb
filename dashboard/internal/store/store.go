// Package store owns dashboard.sqlite: accounts, sessions, settings and the
// audit log (plan G.4, decision J-1). It uses modernc.org/sqlite, a pure-Go
// SQLite, so the dashboard builds without cgo.
package store

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"

	_ "modernc.org/sqlite" // registers the "sqlite" driver
)

// FileName is the dashboard's database inside its data dir.
const FileName = "dashboard.sqlite"

// Store is an open dashboard.sqlite.
type Store struct {
	db   *sql.DB
	path string
}

// Open opens (or creates) dashboard.sqlite in dir and applies every pending
// migration. The folder is created with mode 0700 and the file is made
// 0600: it holds password hashes.
func Open(ctx context.Context, dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	s, err := openFile(filepath.Join(dir, FileName))
	if err != nil {
		return nil, err
	}
	if _, err := s.Migrate(ctx, Latest()); err != nil {
		_ = s.Close()
		return nil, err
	}
	return s, nil
}

// openFile opens the database without migrating it.
func openFile(path string) (*Store, error) {
	// WAL, a 5 s busy timeout and foreign keys, as 0.5 sets them
	// (legacy/node-0.x/core/config-store.ts). _pragma runs on every new connection.
	q := url.Values{}
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Set("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?"+q.Encode())
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open %s: %w", path, err)
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(path, 0o600); err != nil {
			_ = db.Close()
			return nil, fmt.Errorf("chmod %s: %w", path, err)
		}
	}
	return &Store{db: db, path: path}, nil
}

// Path is the database file.
func (s *Store) Path() string { return s.path }

// DB is the underlying handle, for the packages that own each table.
func (s *Store) DB() *sql.DB { return s.db }

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

// JournalMode reports SQLite's journal mode ("wal" when open).
func (s *Store) JournalMode(ctx context.Context) (string, error) {
	var mode string
	err := s.db.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&mode)
	return mode, err
}
