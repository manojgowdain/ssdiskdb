package main

import (
	"bytes"
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
)

// newDashboardDir makes a dashboard.sqlite with the dashboard's own schema.
func newDashboardDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	schema, err := os.ReadFile(filepath.Join("..", "..", "..", "dashboard", "internal", "store", "migrations", "0001_initial.up.sql"))
	if err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(dir, "dashboard.sqlite")))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	for _, stmt := range []string{string(schema), "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)", "INSERT INTO schema_migrations VALUES (1, 'initial', 0)"} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func runCLI(t *testing.T, stdin string, args ...string) (string, error) {
	t.Helper()
	oldArgs, oldIn := os.Args, adminPasswordInput
	os.Args = append([]string{"ssdiskdb"}, args...)
	adminPasswordInput = strings.NewReader(stdin)
	defer func() { os.Args, adminPasswordInput = oldArgs, oldIn }()
	var out bytes.Buffer
	err := run(&out)
	return out.String(), err
}

func query(t *testing.T, dir, q string, args ...any) string {
	t.Helper()
	db, _, err := openAccounts(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	var v sql.NullString
	if err := db.QueryRow(q, args...).Scan(&v); err != nil && err != sql.ErrNoRows {
		t.Fatal(err)
	}
	return v.String
}

func TestCredentialsCreateAndUpdate(t *testing.T) {
	dir := newDashboardDir(t)
	out, err := runCLI(t, "", "credentials", "--username", "admin", "--password", "a-long-secret", "--dashboard-dir", dir)
	if err != nil || !strings.Contains(out, "Admin account created.\nUsername set to: admin\nPassword set.") {
		t.Fatalf("create = %q, %v", out, err)
	}
	hash := query(t, dir, "SELECT password_hash FROM admin_account WHERE id=1")
	if !strings.HasPrefix(hash, "scrypt$16384$8$1$") || !checkPassword("a-long-secret", hash) || checkPassword("wrong-secret", hash) {
		t.Fatalf("stored hash %q", hash)
	}
	db, _, _ := openAccounts(dir)
	_, _ = db.Exec("INSERT INTO sessions VALUES ('t1','admin','admin',0,9999999999999),('t2','dev','junior',0,9999999999999)")
	_ = db.Close()
	pw := filepath.Join(t.TempDir(), "pw")
	_ = os.WriteFile(pw, []byte("another-secret\r\nignored"), 0o600)
	out, err = runCLI(t, "", "credentials", "--username", "root", "--password-file", pw, "--dashboard-dir", dir)
	if err != nil || !strings.Contains(out, "Admin account updated.\nUsername set to: root\nPassword updated.") {
		t.Fatalf("update = %q, %v", out, err)
	}
	if !checkPassword("another-secret", query(t, dir, "SELECT password_hash FROM admin_account")) || query(t, dir, "SELECT username FROM admin_account") != "root" {
		t.Fatal("admin not updated")
	}
	if query(t, dir, "SELECT COUNT(*) FROM sessions WHERE role='admin'") != "0" || query(t, dir, "SELECT COUNT(*) FROM sessions") != "1" {
		t.Fatal("admin sessions must be signed out, others kept")
	}
	other := t.TempDir()
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"--username", "admin", "--dashboard-dir", dir}, "both --username and --password"},
		{[]string{"--username", "a:b", "--password", "a-long-secret", "--dashboard-dir", dir}, "may only contain"},
		{[]string{"--username", "admin", "--password", "short", "--dashboard-dir", dir}, "at least 8 characters"},
		{[]string{"--username", "admin", "--password", "a-long-secret", "--dashboard-dir", other}, "no dashboard.sqlite in"},
	} {
		if _, err := runCLI(t, "", append([]string{"credentials"}, c.args...)...); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v: %v, want %q", c.args, err, c.want)
		}
	}
}

func TestSubaccounts(t *testing.T) {
	dir := newDashboardDir(t)
	if _, err := runCLI(t, "", "subaccount", "create", "--username", "dev", "--password", "dev-password", "--dashboard-dir", dir); err == nil || !strings.Contains(err.Error(), "no admin account exists") {
		t.Fatalf("create before admin: %v", err)
	}
	if _, err := runCLI(t, "", "credentials", "--username", "admin", "--password", "a-long-secret", "--dashboard-dir", dir); err != nil {
		t.Fatal(err)
	}
	if _, err := runCLI(t, "wrong-password\n", "subaccount", "create", "--username", "dev", "--password", "dev-password", "--dashboard-dir", dir); err == nil || !strings.Contains(err.Error(), "invalid admin password") {
		t.Fatalf("wrong admin password: %v", err)
	}
	if _, err := runCLI(t, "", "subaccount", "create", "--username", "dev", "--password", "dev-password", "--dashboard-dir", dir); err == nil || !strings.Contains(err.Error(), "verification required") {
		t.Fatalf("no admin password: %v", err)
	}
	for _, c := range []struct {
		args []string
		want string
	}{
		{[]string{"--username", "admin", "--password", "dev-password"}, "already the admin username"},
		{[]string{"--username", "dev", "--password", "dev-password", "--role", "boss"}, "invalid role"},
	} {
		if _, err := runCLI(t, "a-long-secret\n", append([]string{"subaccount", "create", "--dashboard-dir", dir}, c.args...)...); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%v: %v", c.args, err)
		}
	}
	out, err := runCLI(t, "a-long-secret\n", "subaccount", "create", "--username", "dev", "--password", "dev-password", "--role", "senior", "--dashboard-dir", dir)
	if err != nil || out != "Enter Admin Password to verify: Successfully created sub-account: dev (senior)\n" {
		t.Fatalf("create = %q, %v", out, err)
	}
	if !checkPassword("dev-password", query(t, dir, "SELECT password_hash FROM subaccounts WHERE username='dev'")) {
		t.Fatal("sub-account hash")
	}
	if _, err := runCLI(t, "", "credentials", "--username", "dev", "--password", "a-long-secret", "--dashboard-dir", dir); err == nil || !strings.Contains(err.Error(), "already used by a sub-account") {
		t.Fatalf("admin named like a sub-account: %v", err)
	}
	out, err = runCLI(t, "", "subaccount", "list", "--dashboard-dir", dir)
	if err != nil || out != "\nRegistered Sub-accounts:\n------------------------\n- dev  (Role: senior)\n\n" {
		t.Fatalf("list = %q, %v", out, err)
	}
	pw := filepath.Join(t.TempDir(), "admin")
	_ = os.WriteFile(pw, []byte("a-long-secret\n"), 0o600)
	if _, err := runCLI(t, "", "subaccount", "remove", "ghost", "--admin-password-file", pw, "--dashboard-dir", dir); err == nil || !strings.Contains(err.Error(), `sub-account "ghost" not found`) {
		t.Fatalf("remove ghost: %v", err)
	}
	out, err = runCLI(t, "", "subaccount", "remove", "dev", "--admin-password-file", pw, "--dashboard-dir", dir)
	if err != nil || out != "Successfully removed sub-account: dev\n" {
		t.Fatalf("remove = %q, %v", out, err)
	}
	out, _ = runCLI(t, "", "subaccount", "list", "--dashboard-dir", dir)
	if !strings.Contains(out, "(No sub-accounts registered yet.)") {
		t.Fatalf("empty list = %q", out)
	}
}

func TestCheckPasswordAcceptsLegacySHA256(t *testing.T) {
	// 0.x stored SHA-256 hex; the dashboard upgrades it on sign-in.
	if !checkPassword("password", "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8") || checkPassword("other", "5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8") {
		t.Fatal("legacy hash")
	}
}

type fakeServers struct{ servers []*pb.Server }

func (f *fakeServers) ListServers(context.Context, *pb.Empty, ...grpc.CallOption) (*pb.ServerList, error) {
	return &pb.ServerList{Servers: f.servers}, nil
}
func (f *fakeServers) UpsertServer(_ context.Context, in *pb.UpsertServerRequest, _ ...grpc.CallOption) (*pb.Server, error) {
	key := in.GetApiKey()
	if key == "" {
		key = "ssdb_0123456789abcdef0123456789abcdef"
	}
	s := &pb.Server{Address: in.GetAddress(), ApiKey: key, Status: "allowed"}
	f.servers = append(f.servers, s)
	return s, nil
}
func (f *fakeServers) RemoveServer(_ context.Context, in *pb.ServerAddress, _ ...grpc.CallOption) (*pb.Removed, error) {
	for i, s := range f.servers {
		if s.Address == in.GetAddress() {
			f.servers = append(f.servers[:i], f.servers[i+1:]...)
			return &pb.Removed{Removed: true}, nil
		}
	}
	return &pb.Removed{}, nil
}
func (f *fakeServers) ToggleServerBlocked(_ context.Context, in *pb.ServerAddress, _ ...grpc.CallOption) (*pb.Server, error) {
	for _, s := range f.servers {
		if s.Address == in.GetAddress() {
			s.Status = map[string]string{"allowed": "blocked", "blocked": "allowed"}[s.Status]
			return s, nil
		}
	}
	return nil, nil
}
func (f *fakeServers) ReissueServerKey(_ context.Context, in *pb.ServerAddress, _ ...grpc.CallOption) (*pb.Server, error) {
	return &pb.Server{Address: in.GetAddress(), ApiKey: "ssdb_new"}, nil
}

func TestServerCommands(t *testing.T) {
	fake := &fakeServers{}
	old := openServers
	openServers = func(engine.Target) (serversAPI, func() error, error) { return fake, func() error { return nil }, nil }
	defer func() { openServers = old }()

	out, err := runCLI(t, "", "server", "list")
	if err != nil || !strings.Contains(out, "Allowed Remote Servers") || !strings.Contains(out, "deny-all") {
		t.Fatalf("empty list = %q, %v", out, err)
	}
	if _, err := runCLI(t, "", "server", "add", "app-a", "short"); err == nil || !strings.Contains(err.Error(), "at least 8 characters") {
		t.Fatalf("short key: %v", err)
	}
	out, err = runCLI(t, "", "server", "add", "app-a", "ssdb_custom_key_abcdef1234")
	if err != nil || out != "Successfully allowed server: app-a\nUsed API Key: ssdb_custom_key_abcdef1234\n" {
		t.Fatalf("add = %q, %v", out, err)
	}
	out, _ = runCLI(t, "", "server", "list")
	if !strings.Contains(out, "- app-a  (API Key: ssdb_…1234)") || strings.Contains(out, "ssdb_custom_key_abcdef1234") || !strings.Contains(out, "--show-keys") {
		t.Fatalf("masked list = %q", out)
	}
	out, _ = runCLI(t, "", "server", "list", "--show-keys")
	if !strings.Contains(out, "ssdb_custom_key_abcdef1234") {
		t.Fatalf("shown list = %q", out)
	}
	out, _ = runCLI(t, "", "server", "block", "app-a")
	if out != "Server app-a is now blocked.\n" {
		t.Fatalf("block = %q", out)
	}
	if out, _ = runCLI(t, "", "server", "list"); !strings.Contains(out, "[blocked]") {
		t.Fatalf("blocked list = %q", out)
	}
	if out, _ = runCLI(t, "", "server", "reissue", "app-a"); out != "New API key for app-a: ssdb_new\n" {
		t.Fatalf("reissue = %q", out)
	}
	if out, _ = runCLI(t, "", "server", "remove", "app-a"); out != "Successfully removed server: app-a\n" {
		t.Fatalf("remove = %q", out)
	}
	if _, err := runCLI(t, "", "server", "remove", "app-a"); err == nil || !strings.Contains(err.Error(), `server "app-a" not found`) {
		t.Fatalf("remove again: %v", err)
	}
	if _, err := runCLI(t, "", "server", "add"); err == nil || !strings.Contains(err.Error(), "address") {
		t.Fatalf("add without address: %v", err)
	}
}

// With schema v2 the engine lists "••••" and the last 4 characters of each key.
func TestServerListWithHashedKeys(t *testing.T) {
	fake := &fakeServers{servers: []*pb.Server{{Address: "app-a", ApiKey: "••••1234", Status: "allowed"}}}
	old := openServers
	openServers = func(engine.Target) (serversAPI, func() error, error) { return fake, func() error { return nil }, nil }
	defer func() { openServers = old }()
	for _, args := range [][]string{{"server", "list"}, {"server", "list", "--show-keys"}} {
		out, err := runCLI(t, "", args...)
		if err != nil || !strings.Contains(out, "- app-a  (API Key: ••••1234)") || !strings.Contains(out, "only a hash") {
			t.Fatalf("%v = %q, %v", args, out, err)
		}
	}
}

func TestServerScopes(t *testing.T) {
	fake := &scopedServers{fakeServers: fakeServers{servers: []*pb.Server{{Address: "app-a", ApiKey: "••••1234", Status: "allowed"}}}}
	old := openServers
	openServers = func(engine.Target) (serversAPI, func() error, error) { return fake, func() error { return nil }, nil }
	defer func() { openServers = old }()
	out, err := runCLI(t, "", "server", "scopes", "app-a", "--permissions", "read, subscribe", "--keys", "cache:*")
	if err != nil || out != "Access for app-a: permissions: read,subscribe; keys: cache:*\n" {
		t.Fatalf("scopes = %q, %v", out, err)
	}
	if !fake.last.GetKeepKey() || fake.last.GetScopesJson() != `{"keys":["cache:*"],"permissions":["read","subscribe"]}` {
		t.Fatalf("request = %v", fake.last)
	}
	if out, _ = runCLI(t, "", "server", "list"); !strings.Contains(out, "[permissions: read,subscribe; keys: cache:*]") {
		t.Fatalf("list = %q", out)
	}
	if out, err = runCLI(t, "", "server", "scopes", "app-a", "--full"); err != nil || out != "Access for app-a: full access\n" || fake.last.GetScopesJson() != "" {
		t.Fatalf("full = %q, %v", out, err)
	}
	if _, err = runCLI(t, "", "server", "scopes", "app-a"); err == nil {
		t.Fatal("scopes without flags must fail")
	}
	out, err = runCLI(t, "", "server", "scopes", "app-a", "--rate", "600/1m", "--burst", "50")
	if err != nil || fake.last.GetScopesJson() != `{"rate":{"burst":50,"limit":600,"period":60000}}` {
		t.Fatalf("rate = %q, %v (%s)", out, err, fake.last.GetScopesJson())
	}
	for _, bad := range [][]string{{"--rate", "fast"}, {"--rate", "0/1s"}, {"--rate", "5/2d"}, {"--burst", "3", "--keys", "a"}} {
		if _, err := runCLI(t, "", append([]string{"server", "scopes", "app-a"}, bad...)...); err == nil {
			t.Fatalf("%v must fail", bad)
		}
	}
}

// scopedServers stores scopes like the engine (keep_key updates in place).
type scopedServers struct {
	fakeServers
	last *pb.UpsertServerRequest
}

func (f *scopedServers) UpsertServer(_ context.Context, in *pb.UpsertServerRequest, _ ...grpc.CallOption) (*pb.Server, error) {
	f.last = in
	for _, s := range f.servers {
		if s.Address == in.GetAddress() {
			s.ScopesJson = in.GetScopesJson()
			return s, nil
		}
	}
	return nil, nil
}
