package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"regexp"
	"sort"
	"strconv"
	"time"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Migration is one numbered schema change with its undo script.
type Migration struct {
	Version int
	Name    string
	Up      string
	Down    string
}

var migrationName = regexp.MustCompile(`^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$`)

// migrations is the embedded list, sorted by version. Each version needs
// both an up and a down file.
var migrations = mustLoadMigrations(migrationFiles)

func mustLoadMigrations(fsys fs.FS) []Migration {
	ms, err := loadMigrations(fsys)
	if err != nil {
		panic(err)
	}
	return ms
}

func loadMigrations(fsys fs.FS) ([]Migration, error) {
	entries, err := fs.ReadDir(fsys, "migrations")
	if err != nil {
		return nil, err
	}
	byVersion := map[int]*Migration{}
	for _, e := range entries {
		m := migrationName.FindStringSubmatch(e.Name())
		if m == nil {
			return nil, fmt.Errorf("migration file %q: want NNNN_name.up.sql or NNNN_name.down.sql", e.Name())
		}
		v, _ := strconv.Atoi(m[1])
		body, err := fs.ReadFile(fsys, "migrations/"+e.Name())
		if err != nil {
			return nil, err
		}
		mig := byVersion[v]
		if mig == nil {
			mig = &Migration{Version: v, Name: m[2]}
			byVersion[v] = mig
		} else if mig.Name != m[2] {
			return nil, fmt.Errorf("migration %04d has two names: %q and %q", v, mig.Name, m[2])
		}
		if m[3] == "up" {
			mig.Up = string(body)
		} else {
			mig.Down = string(body)
		}
	}
	out := make([]Migration, 0, len(byVersion))
	for _, m := range byVersion {
		if m.Up == "" || m.Down == "" {
			return nil, fmt.Errorf("migration %04d_%s needs both an up and a down file", m.Version, m.Name)
		}
		out = append(out, *m)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Version < out[j].Version })
	for i, m := range out {
		if m.Version != i+1 {
			return nil, fmt.Errorf("migrations must be numbered 1, 2, 3, …: found %04d at position %d", m.Version, i+1)
		}
	}
	return out, nil
}

// Latest is the newest schema version this build knows.
func Latest() int { return len(migrations) }

// ErrNewerSchema means the file was written by a newer dashboard.
var ErrNewerSchema = errors.New("dashboard.sqlite was written by a newer ssdiskdb-dashboard")

const createMigrationsTable = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
)`

// Version is the highest applied migration (0 for an empty file).
func (s *Store) Version(ctx context.Context) (int, error) {
	if _, err := s.db.ExecContext(ctx, createMigrationsTable); err != nil {
		return 0, err
	}
	var v sql.NullInt64
	if err := s.db.QueryRowContext(ctx, "SELECT MAX(version) FROM schema_migrations").Scan(&v); err != nil {
		return 0, err
	}
	return int(v.Int64), nil
}

// Migrate moves the schema up or down to target, one migration per
// transaction, and returns the versions it applied (negative for a down
// step). A file newer than this build is refused rather than touched.
func (s *Store) Migrate(ctx context.Context, target int) ([]int, error) {
	if target < 0 || target > Latest() {
		return nil, fmt.Errorf("schema version %d does not exist (0-%d)", target, Latest())
	}
	current, err := s.Version(ctx)
	if err != nil {
		return nil, err
	}
	if current > Latest() {
		return nil, fmt.Errorf("%w (schema %d, this build knows up to %d)", ErrNewerSchema, current, Latest())
	}
	var done []int
	for current < target {
		m := migrations[current]
		if err := s.apply(ctx, m.Up, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
				m.Version, m.Name, time.Now().UnixMilli())
			return err
		}); err != nil {
			return done, fmt.Errorf("migration %04d_%s up: %w", m.Version, m.Name, err)
		}
		done = append(done, m.Version)
		current++
	}
	for current > target {
		m := migrations[current-1]
		if err := s.apply(ctx, m.Down, func(tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, "DELETE FROM schema_migrations WHERE version = ?", m.Version)
			return err
		}); err != nil {
			return done, fmt.Errorf("migration %04d_%s down: %w", m.Version, m.Name, err)
		}
		done = append(done, -m.Version)
		current--
	}
	return done, nil
}

// apply runs script and record in one transaction.
func (s *Store) apply(ctx context.Context, script string, record func(*sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, script); err != nil {
		return err
	}
	if err := record(tx); err != nil {
		return err
	}
	return tx.Commit()
}
