package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// BackupFileName is the snapshot of the engine's file taken before the
// first-run import (plan G.4). It goes in the dashboard's data dir, so the
// dashboard never writes into the engine's folder.
const BackupFileName = "ssdiskdb-config.sqlite.pre-1.0.bak"

// SourceSchemaVersion is the oldest engine SQLite schema the import reads (0.5,
// PRAGMA user_version 1).
const SourceSchemaVersion = 1

// NewestSourceSchemaVersion is the newest one: schema 2 (step 13.1) only
// changes how API keys are stored; the accounts it copies are the same.
const NewestSourceSchemaVersion = 2

// ErrUnsupportedSource means the engine file is not schema 1 or 2.
var ErrUnsupportedSource = errors.New("unsupported engine config file")

// ImportResult says what the first-run import did. Imported is false when
// dashboard.sqlite already existed or there was no engine file to read.
type ImportResult struct {
	Imported    bool
	Source      string
	Backup      string
	Admin       bool
	Subaccounts int
	Connection  bool
}

// OpenOrImport opens dashboard.sqlite in dir. When the file does not exist
// yet and engineDB (the engine's ssdiskdb-config.sqlite) does, it first
// imports the accounts and the connection setting from it (step 7.3):
//
//  1. engineDB is opened read-only and only read: never written, never
//     migrated, its rows never deleted, so 0.5 still signs in after a
//     rollback;
//  2. a consistent snapshot goes to dir/ssdiskdb-config.sqlite.pre-1.0.bak;
//  3. the new database is built under a temporary name from that snapshot
//     (admin_account, subaccounts, meta.connection → settings.connection)
//     and renamed to dashboard.sqlite only when complete, so an interrupted
//     import is redone at the next start.
//
// Sessions are not copied: users sign in again once.
func OpenOrImport(ctx context.Context, dir, engineDB string) (*Store, ImportResult, error) {
	final := filepath.Join(dir, FileName)
	if _, err := os.Stat(final); err == nil {
		s, err := Open(ctx, dir)
		return s, ImportResult{}, err
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, ImportResult{}, err
	}
	if engineDB == "" {
		s, err := Open(ctx, dir)
		return s, ImportResult{}, err
	}
	if _, err := os.Stat(engineDB); errors.Is(err, os.ErrNotExist) {
		s, err := Open(ctx, dir)
		return s, ImportResult{}, err
	} else if err != nil {
		return nil, ImportResult{}, err
	}

	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, ImportResult{}, fmt.Errorf("create data dir: %w", err)
	}
	res := ImportResult{Source: engineDB, Backup: filepath.Join(dir, BackupFileName)}
	if err := snapshot(ctx, engineDB, res.Backup); err != nil {
		return nil, ImportResult{}, err
	}

	tmp := final + ".import-tmp"
	removeDB(tmp)
	if err := buildFromSnapshot(ctx, tmp, res.Backup, &res); err != nil {
		removeDB(tmp)
		return nil, ImportResult{}, err
	}
	if err := os.Rename(tmp, final); err != nil {
		removeDB(tmp)
		return nil, ImportResult{}, fmt.Errorf("install %s: %w", final, err)
	}
	res.Imported = true
	s, err := Open(ctx, dir)
	if err != nil {
		return nil, ImportResult{}, err
	}
	return s, res, nil
}

// openReadOnly opens an SQLite file that must not be changed.
func openReadOnly(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?mode=ro&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err := db.Ping(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("open %s read-only: %w", path, err)
	}
	return db, nil
}

// snapshot checks the engine file's schema and copies it, consistently and
// including anything still in its WAL, to backup.
func snapshot(ctx context.Context, src, backup string) error {
	db, err := openReadOnly(src)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	var v int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&v); err != nil {
		return fmt.Errorf("read %s: %w", src, err)
	}
	if v < SourceSchemaVersion || v > NewestSourceSchemaVersion {
		return fmt.Errorf("%w: %s has schema %d, this dashboard imports schemas %d (SSDiskDB 0.5) to %d", ErrUnsupportedSource, src, v, SourceSchemaVersion, NewestSourceSchemaVersion)
	}
	// VACUUM INTO refuses an existing file; a stale one is ours, from an
	// import that did not finish.
	if err := os.Remove(backup); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if _, err := db.ExecContext(ctx, "VACUUM INTO ?", backup); err != nil {
		return fmt.Errorf("back up %s: %w", src, err)
	}
	return nil
}

// buildFromSnapshot creates a migrated database at path and copies the
// accounts and the connection setting from the snapshot, in one transaction.
func buildFromSnapshot(ctx context.Context, path, snap string, res *ImportResult) (err error) {
	src, err := openReadOnly(snap)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()

	dst, err := openFile(path)
	if err != nil {
		return err
	}
	defer func() {
		if cerr := dst.Close(); err == nil {
			err = cerr
		}
	}()
	if _, err := dst.Migrate(ctx, Latest()); err != nil {
		return err
	}

	tx, err := dst.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var username, hash string
	var updatedAt int64
	switch err := src.QueryRowContext(ctx, "SELECT username, password_hash, updated_at FROM admin_account WHERE id = 1").Scan(&username, &hash, &updatedAt); {
	case errors.Is(err, sql.ErrNoRows):
		// A 0.5 folder without an admin yet: the setup link creates one.
	case err != nil:
		return fmt.Errorf("read admin_account: %w", err)
	default:
		if _, err := tx.ExecContext(ctx, "INSERT INTO admin_account (id, username, password_hash, updated_at) VALUES (1, ?, ?, ?)", username, hash, updatedAt); err != nil {
			return fmt.Errorf("copy admin_account: %w", err)
		}
		res.Admin = true
	}

	rows, err := src.QueryContext(ctx, "SELECT username, password_hash, role, created_at FROM subaccounts ORDER BY username")
	if err != nil {
		return fmt.Errorf("read subaccounts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var u, h, role string
		var created int64
		if err := rows.Scan(&u, &h, &role, &created); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO subaccounts (username, password_hash, role, created_at) VALUES (?, ?, ?, ?)", u, h, role, created); err != nil {
			return fmt.Errorf("copy sub-account %q: %w", u, err)
		}
		res.Subaccounts++
	}
	if err := rows.Err(); err != nil {
		return err
	}

	now := time.Now().UnixMilli()
	var conn string
	switch err := src.QueryRowContext(ctx, "SELECT value FROM meta WHERE key = 'connection'").Scan(&conn); {
	case errors.Is(err, sql.ErrNoRows):
	case err != nil:
		return fmt.Errorf("read meta.connection: %w", err)
	default:
		if _, err := tx.ExecContext(ctx, "INSERT INTO settings (key, value, updated_at) VALUES ('connection', ?, ?)", conn, now); err != nil {
			return fmt.Errorf("copy connection setting: %w", err)
		}
		res.Connection = true
	}

	detail := fmt.Sprintf("admin=%t subaccounts=%d connection=%t backup=%s", res.Admin, res.Subaccounts, res.Connection, BackupFileName)
	if _, err := tx.ExecContext(ctx, "INSERT INTO audit_log (at, actor, role, action, target, detail) VALUES (?, 'system', 'system', 'import.v0.5', ?, ?)", now, res.Source, detail); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	// Fold the WAL into the file before the rename moves only the main file.
	_, err = dst.db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE)")
	return err
}

// removeDB deletes an SQLite file and its -wal and -shm companions.
func removeDB(path string) {
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		_ = os.Remove(path + suffix)
	}
}
