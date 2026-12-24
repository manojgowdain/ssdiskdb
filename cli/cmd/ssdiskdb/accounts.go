package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"golang.org/x/crypto/scrypt"
	"google.golang.org/grpc"
	_ "modernc.org/sqlite" // dashboard.sqlite
)

// Accounts live in the dashboard's dashboard.sqlite (plan E.4 and G.4):
// `credentials` and `subaccount` write it directly, as 0.5 wrote its own
// SQLite file, and the dashboard can run at the same time (WAL, busy timeout).
// Remote servers and their API keys belong to the engine (decision J-1), so
// `server` goes through the engine admin API.

const noAdmin = "no admin account exists; create it first: ssdiskdb credentials --username <name> --password <password>"

// dashboardDir is --dashboard-dir, SSDISKDB_DASHBOARD_DATA_DIR, the service's
// dashboard folder (SSDISKDB_SERVICE_HOME/dashboard) or ~/.ssdiskdb/dashboard,
// the dashboard's own default.
func dashboardDir(flag string) string {
	if flag != "" {
		return flag
	}
	if dir := os.Getenv("SSDISKDB_DASHBOARD_DATA_DIR"); dir != "" {
		return dir
	}
	if home := os.Getenv("SSDISKDB_SERVICE_HOME"); home != "" {
		return filepath.Join(home, "dashboard")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".ssdiskdb", "dashboard")
	}
	return filepath.Join(".ssdiskdb", "dashboard")
}

// openAccounts opens an existing dashboard.sqlite. The schema belongs to the
// dashboard, so a missing or empty file is refused instead of created here.
func openAccounts(dir string) (*sql.DB, string, error) {
	path := filepath.Join(dir, "dashboard.sqlite")
	if _, err := os.Stat(path); err != nil {
		return nil, path, fmt.Errorf("no dashboard.sqlite in %s: start the dashboard once (ssdiskdb service start, or ssdiskdb-dashboard --data-dir %s), or pass --dashboard-dir <folder>", dir, dir)
	}
	q := url.Values{}
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Set("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(path)+"?"+q.Encode())
	if err != nil {
		return nil, path, err
	}
	var version sql.NullInt64
	if err := db.QueryRow("SELECT MAX(version) FROM schema_migrations").Scan(&version); err != nil || version.Int64 < 1 {
		_ = db.Close()
		return nil, path, fmt.Errorf("%s is not a dashboard database (start the dashboard once to create it)", path)
	}
	return db, path, nil
}

var accountName = regexp.MustCompile("^[A-Za-z0-9._@-]+$")

// validateUsername and validatePassword are the dashboard's rules
// (dashboard/internal/store/password.go).
func validateUsername(name string) error {
	switch {
	case strings.TrimSpace(name) == "":
		return errors.New("username is required")
	case strings.TrimSpace(name) != name:
		return errors.New("username must not start or end with spaces")
	case len(utf16.Encode([]rune(name))) > 64:
		return errors.New("username must be at most 64 characters")
	case !accountName.MatchString(name):
		return errors.New("username may only contain letters, digits, '.', '_', '@' and '-'")
	}
	return nil
}

func validatePassword(password string) error {
	switch n := len(utf16.Encode([]rune(password))); {
	case n < 8:
		return errors.New("password must be at least 8 characters")
	case n > 1024:
		return errors.New("password must be at most 1024 characters")
	}
	return nil
}

// hashPassword writes the dashboard's format: scrypt$N$r$p$salt$key.
func hashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := scrypt.Key([]byte(password), salt, 16384, 8, 1, 32)
	if err != nil {
		return "", err
	}
	return "scrypt$16384$8$1$" + base64.StdEncoding.EncodeToString(salt) + "$" + base64.StdEncoding.EncodeToString(key), nil
}

// checkPassword accepts the dashboard's scrypt hashes and 0.x SHA-256 hex.
func checkPassword(password, stored string) bool {
	if len(stored) == 64 {
		if expected, err := hex.DecodeString(stored); err == nil {
			actual := sha256.Sum256([]byte(password))
			return subtle.ConstantTimeCompare(actual[:], expected) == 1
		}
	}
	parts := strings.Split(stored, "$")
	if len(parts) != 6 || parts[0] != "scrypt" {
		return false
	}
	n, e1 := strconv.Atoi(parts[1])
	r, e2 := strconv.Atoi(parts[2])
	p, e3 := strconv.Atoi(parts[3])
	if e1 != nil || e2 != nil || e3 != nil || r < 1 || r > 32 || p < 1 || p > 16 || n < 2 || n&(n-1) != 0 || n > (64<<20)/(128*r) {
		return false
	}
	salt, e1 := base64.StdEncoding.DecodeString(parts[4])
	expected, e2 := base64.StdEncoding.DecodeString(parts[5])
	if e1 != nil || e2 != nil || len(salt) < 8 || len(expected) < 16 || len(expected) > 128 {
		return false
	}
	actual, err := scrypt.Key([]byte(password), salt, n, r, p, len(expected))
	return err == nil && subtle.ConstantTimeCompare(actual, expected) == 1
}

// secret is --<name>-file (first line), else --<name>.
func secret(cmd *cobra.Command, name string) (string, error) {
	if file, _ := cmd.Flags().GetString(name + "-file"); file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return "", fmt.Errorf("read --%s-file: %w", name, err)
		}
		return strings.TrimRight(strings.SplitN(string(data), "\n", 2)[0], "\r"), nil
	}
	value, _ := cmd.Flags().GetString(name)
	return value, nil
}

// adminPasswordInput is where setup reads its answers, and `subaccount create/remove` the admin
// password when no --admin-password-file is given; tests replace it.
var adminPasswordInput io.Reader = os.Stdin

// confirmAdmin asks for the admin password, as 0.5 did, and checks it.
func confirmAdmin(cmd *cobra.Command, db *sql.DB) error {
	var stored string
	if err := db.QueryRow("SELECT password_hash FROM admin_account WHERE id=1").Scan(&stored); errors.Is(err, sql.ErrNoRows) {
		return errors.New(noAdmin)
	} else if err != nil {
		return err
	}
	password, err := secret(cmd, "admin-password")
	if err != nil {
		return err
	}
	if password == "" {
		_, _ = fmt.Fprint(cmd.ErrOrStderr(), "Enter Admin Password to verify: ")
		line, _ := bufio.NewReader(adminPasswordInput).ReadString('\n')
		password = strings.TrimRight(line, "\r\n")
	}
	if password == "" {
		return errors.New("admin password verification required")
	}
	if !checkPassword(password, stored) {
		return errors.New("invalid admin password; nothing was changed")
	}
	return nil
}

var errAdminExists = errors.New("the dashboard already has an admin account")

// saveAdmin creates the dashboard admin, or changes it when replace is set.
func saveAdmin(db *sql.DB, username, password string, replace bool) (created bool, err error) {
	hash, err := hashPassword(password)
	if err != nil {
		return false, err
	}
	tx, err := db.BeginTx(context.Background(), nil)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	var taken, existing int
	if err := tx.QueryRow("SELECT COUNT(*) FROM subaccounts WHERE username=?", username).Scan(&taken); err != nil {
		return false, err
	}
	if taken > 0 {
		return false, fmt.Errorf("%q is already used by a sub-account", username)
	}
	if err := tx.QueryRow("SELECT COUNT(*) FROM admin_account").Scan(&existing); err != nil {
		return false, err
	}
	if existing > 0 && !replace {
		return false, errAdminExists
	}
	if _, err := tx.Exec("INSERT INTO admin_account(id,username,password_hash,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET username=excluded.username,password_hash=excluded.password_hash,updated_at=excluded.updated_at", username, hash, time.Now().UnixMilli()); err != nil {
		return false, err
	}
	// Signed-in admin sessions belong to the old credentials.
	if _, err := tx.Exec("DELETE FROM sessions WHERE role='admin'"); err != nil {
		return false, err
	}
	return existing == 0, tx.Commit()
}

func accountCommands() []*cobra.Command {
	var dir string
	dirFlag := func(c *cobra.Command) {
		c.PersistentFlags().StringVar(&dir, "dashboard-dir", "", "the dashboard's data folder with dashboard.sqlite (or SSDISKDB_DASHBOARD_DATA_DIR; default ~/.ssdiskdb/dashboard)")
	}

	credentials := &cobra.Command{
		Use:   "credentials --username <name> --password <password>",
		Short: "Create or update the dashboard admin account",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			username, _ := cmd.Flags().GetString("username")
			password, err := secret(cmd, "password")
			if err != nil {
				return err
			}
			if username == "" || password == "" {
				return errors.New("both --username and --password (or --password-file) are required")
			}
			if err := validateUsername(username); err != nil {
				return err
			}
			if err := validatePassword(password); err != nil {
				return err
			}
			db, path, err := openAccounts(dashboardDir(dir))
			if err != nil {
				return err
			}
			defer func() { _ = db.Close() }()
			out := cmd.OutOrStdout()
			_, _ = fmt.Fprintf(out, "Opening dashboard accounts at %s...\n", path)
			created, err := saveAdmin(db, username, password, true)
			if err != nil {
				return err
			}
			if created {
				_, err = fmt.Fprintf(out, "Admin account created.\nUsername set to: %s\nPassword set. The password is not shown for security.\n", username)
			} else {
				_, err = fmt.Fprintf(out, "Admin account updated.\nUsername set to: %s\nPassword updated. The password is not shown for security. Admin dashboard sessions were signed out.\n", username)
			}
			return err
		},
	}
	credentials.Flags().String("username", "", "admin username")
	credentials.Flags().String("password", "", "admin password, at least 8 characters (other users may see it in the process list; prefer --password-file)")
	credentials.Flags().String("password-file", "", "file whose first line is the admin password")
	dirFlag(credentials)

	sub := &cobra.Command{Use: "subaccount", Short: "Manage dashboard sub-accounts (junior / senior developers)", Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			return errors.New("subcommand 'create', 'remove' or 'list' is required. See: ssdiskdb subaccount --help")
		}}
	dirFlag(sub)
	sub.PersistentFlags().String("admin-password-file", "", "file with the admin password (else it is asked for on standard input)")

	create := &cobra.Command{Use: "create --username <name> --password <password> [--role junior|senior]", Short: "Create or update a sub-account", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			username, _ := cmd.Flags().GetString("username")
			role, _ := cmd.Flags().GetString("role")
			password, err := secret(cmd, "password")
			if err != nil {
				return err
			}
			db, _, err := openAccounts(dashboardDir(dir))
			if err != nil {
				return err
			}
			defer func() { _ = db.Close() }()
			var admin string
			if err := db.QueryRow("SELECT username FROM admin_account WHERE id=1").Scan(&admin); errors.Is(err, sql.ErrNoRows) {
				return errors.New(noAdmin)
			} else if err != nil {
				return err
			}
			if username == "" || password == "" {
				return errors.New("both --username and --password (or --password-file) are required")
			}
			if role != "junior" && role != "senior" {
				return errors.New("invalid role: must be 'junior' or 'senior'")
			}
			if err := validateUsername(username); err != nil {
				return err
			}
			if err := validatePassword(password); err != nil {
				return err
			}
			if username == admin {
				return fmt.Errorf("%q is already the admin username", username)
			}
			if err := confirmAdmin(cmd, db); err != nil {
				return err
			}
			hash, err := hashPassword(password)
			if err != nil {
				return err
			}
			tx, err := db.Begin()
			if err != nil {
				return err
			}
			defer func() { _ = tx.Rollback() }()
			if _, err := tx.Exec("INSERT INTO subaccounts(username,password_hash,role,created_at) VALUES(?,?,?,?) ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,role=excluded.role", username, hash, role, time.Now().UnixMilli()); err != nil {
				return err
			}
			if _, err := tx.Exec("DELETE FROM sessions WHERE username=? AND role!='admin'", username); err != nil {
				return err
			}
			if err := tx.Commit(); err != nil {
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Successfully created sub-account: %s (%s)\n", username, role)
			return err
		}}
	create.Flags().String("username", "", "sub-account username")
	create.Flags().String("password", "", "sub-account password, at least 8 characters")
	create.Flags().String("password-file", "", "file whose first line is the sub-account password")
	create.Flags().String("role", "junior", "junior or senior")

	remove := &cobra.Command{Use: "remove <username>", Short: "Remove a sub-account", Args: cobra.ArbitraryArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			db, _, err := openAccounts(dashboardDir(dir))
			if err != nil {
				return err
			}
			defer func() { _ = db.Close() }()
			if len(args) != 1 {
				return errors.New("username is required: ssdiskdb subaccount remove <username>")
			}
			if err := confirmAdmin(cmd, db); err != nil {
				return err
			}
			tx, err := db.Begin()
			if err != nil {
				return err
			}
			defer func() { _ = tx.Rollback() }()
			res, err := tx.Exec("DELETE FROM subaccounts WHERE username=?", args[0])
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n == 0 {
				return fmt.Errorf("sub-account %q not found", args[0])
			}
			if _, err := tx.Exec("DELETE FROM sessions WHERE username=? AND role!='admin'", args[0]); err != nil {
				return err
			}
			if err := tx.Commit(); err != nil {
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Successfully removed sub-account: %s\n", args[0])
			return err
		}}

	list := &cobra.Command{Use: "list", Short: "List sub-accounts", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			db, _, err := openAccounts(dashboardDir(dir))
			if err != nil {
				return err
			}
			defer func() { _ = db.Close() }()
			rows, err := db.Query("SELECT username, role FROM subaccounts ORDER BY username")
			if err != nil {
				return err
			}
			defer func() { _ = rows.Close() }()
			var b strings.Builder
			b.WriteString("\nRegistered Sub-accounts:\n------------------------\n")
			count := 0
			for rows.Next() {
				var name, role string
				if err := rows.Scan(&name, &role); err != nil {
					return err
				}
				fmt.Fprintf(&b, "- %s  (Role: %s)\n", name, role)
				count++
			}
			if err := rows.Err(); err != nil {
				return err
			}
			if count == 0 {
				b.WriteString("(No sub-accounts registered yet.)\n")
			}
			_, err = fmt.Fprintln(cmd.OutOrStdout(), b.String())
			return err
		}}
	sub.AddCommand(create, remove, list)
	return []*cobra.Command{credentials, sub, serverCommand()}
}

// serversAPI is the part of the engine admin API behind `ssdiskdb server`.
type serversAPI interface {
	ListServers(ctx context.Context, in *pb.Empty, opts ...grpc.CallOption) (*pb.ServerList, error)
	UpsertServer(ctx context.Context, in *pb.UpsertServerRequest, opts ...grpc.CallOption) (*pb.Server, error)
	RemoveServer(ctx context.Context, in *pb.ServerAddress, opts ...grpc.CallOption) (*pb.Removed, error)
	ToggleServerBlocked(ctx context.Context, in *pb.ServerAddress, opts ...grpc.CallOption) (*pb.Server, error)
	ReissueServerKey(ctx context.Context, in *pb.ServerAddress, opts ...grpc.CallOption) (*pb.Server, error)
}

var openServers = func(t engine.Target) (serversAPI, func() error, error) {
	c, err := engine.Open(t)
	if err != nil {
		return nil, nil, err
	}
	return c, c.Close, nil
}

// shortKey hides most of an API key: ssdb_…1234.
// parseRate reads "<count>/<duration>" (100/1s, 600/1m, 5/500ms).
func parseRate(text string) (int64, int64, error) {
	count, duration, ok := strings.Cut(strings.TrimSpace(text), "/")
	n, err := strconv.ParseInt(strings.TrimSpace(count), 10, 64)
	if !ok || err != nil || n < 1 {
		return 0, 0, fmt.Errorf("--rate must look like 100/1s: a count of 1 or more, '/', a duration")
	}
	d, err := time.ParseDuration(strings.TrimSpace(duration))
	if err != nil || d < time.Millisecond || d > 24*time.Hour {
		return 0, 0, fmt.Errorf("--rate duration must be from 1ms to 24h, such as 1s or 1m")
	}
	return n, d.Milliseconds(), nil
}

func splitList(text string) []string {
	items := []string{}
	for _, item := range strings.Split(text, ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}

// describeScopes renders stored scopes JSON in one line: "full access", or
// the permissions and key patterns.
func describeScopes(text string) string {
	if text == "" {
		return "full access"
	}
	var rules struct {
		Permissions *[]string
		Keys        []string
		Rate        *struct{ Limit, Period, Burst int64 }
	}
	if json.Unmarshal([]byte(text), &rules) != nil {
		return text
	}
	what := "all permissions"
	if rules.Permissions != nil {
		what = "permissions: " + strings.Join(*rules.Permissions, ",")
		if len(*rules.Permissions) == 0 {
			what = "no permissions"
		}
	}
	if len(rules.Keys) > 0 {
		what += "; keys: " + strings.Join(rules.Keys, ",")
	}
	if r := rules.Rate; r != nil {
		what += fmt.Sprintf("; at most %d requests per %s (burst %d)", r.Limit, time.Duration(r.Period)*time.Millisecond, r.Burst)
	}
	return what
}

func shortKey(key string) string {
	if strings.HasPrefix(key, "•") {
		return key // the engine stores only a hash: it sends "••••" and the last 4 characters
	}
	if len(key) >= 12 {
		return key[:5] + "…" + key[len(key)-4:]
	}
	return "********"
}

func serverCommand() *cobra.Command {
	var target engine.Target
	parent := &cobra.Command{Use: "server", Short: "Manage the remote servers allowed to connect and their API keys (engine)", Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			return errors.New("subcommand 'add', 'remove', 'list', 'block' or 'reissue' is required. See: ssdiskdb server --help")
		}}
	flags := parent.PersistentFlags()
	flags.StringVar(&target.DataDir, "path", "", "the engine's data folder (its admin.token is used)")
	flags.StringVar(&target.Admin, "admin", "", "engine admin API host:port (default 127.0.0.1:8973, or SSDISKDB_ENGINE_ADMIN_ADDR)")
	flags.StringVar(&target.TokenFile, "token-file", "", "file with the engine admin token (or SSDISKDB_ENGINE_ADMIN_TOKEN_FILE)")

	with := func(fn func(ctx context.Context, api serversAPI) error) error {
		api, closeFn, err := openServers(target)
		if err != nil {
			return engine.Message(err)
		}
		defer func() { _ = closeFn() }()
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := fn(ctx, api); err != nil {
			return engine.Message(err)
		}
		return nil
	}
	address := func(args []string) (string, error) {
		if len(args) == 0 {
			return "", errors.New("address (IP, domain or server ID) is required")
		}
		return args[0], nil
	}

	parent.AddCommand(&cobra.Command{Use: "add <address> [api-key]", Short: "Allow a server (an IP, domain or server ID); the key is generated unless given", Args: cobra.ArbitraryArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			addr, err := address(args)
			if err != nil {
				return err
			}
			key := ""
			if len(args) > 1 {
				key = args[1]
				if len(key) < 8 {
					return errors.New("a custom API key must be at least 8 characters")
				}
			}
			return with(func(ctx context.Context, api serversAPI) error {
				s, err := api.UpsertServer(ctx, &pb.UpsertServerRequest{Address: addr, ApiKey: key})
				if err != nil {
					return err
				}
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "Successfully allowed server: %s\nUsed API Key: %s\n", s.GetAddress(), s.GetApiKey())
				return err
			})
		}})
	parent.AddCommand(&cobra.Command{Use: "remove <address>", Short: "Remove a server", Args: cobra.ArbitraryArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			addr, err := address(args)
			if err != nil {
				return err
			}
			return with(func(ctx context.Context, api serversAPI) error {
				r, err := api.RemoveServer(ctx, &pb.ServerAddress{Address: addr})
				if err != nil {
					return err
				}
				if !r.GetRemoved() {
					return fmt.Errorf("server %q not found", addr)
				}
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "Successfully removed server: %s\n", addr)
				return err
			})
		}})
	parent.AddCommand(&cobra.Command{Use: "block <address>", Short: "Block a server, or allow it again", Args: cobra.ArbitraryArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			addr, err := address(args)
			if err != nil {
				return err
			}
			return with(func(ctx context.Context, api serversAPI) error {
				s, err := api.ToggleServerBlocked(ctx, &pb.ServerAddress{Address: addr})
				if err != nil {
					return err
				}
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "Server %s is now %s.\n", s.GetAddress(), s.GetStatus())
				return err
			})
		}})
	parent.AddCommand(&cobra.Command{Use: "reissue <address>", Short: "Give a server a new API key (the old one stops working)", Args: cobra.ArbitraryArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			addr, err := address(args)
			if err != nil {
				return err
			}
			return with(func(ctx context.Context, api serversAPI) error {
				s, err := api.ReissueServerKey(ctx, &pb.ServerAddress{Address: addr})
				if err != nil {
					return err
				}
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "New API key for %s: %s\n", s.GetAddress(), s.GetApiKey())
				return err
			})
		}})
	scopes := &cobra.Command{Use: "scopes <address> [--permissions read,write,publish,subscribe] [--keys 'cache:*,user:*'] [--rate 100/1s [--burst n]] [--full]",
		Short: "Limit what a server's API key may do (permissions, key patterns, request limit); each call sets the whole rule", Args: cobra.ArbitraryArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			addr, err := address(args)
			if err != nil {
				return err
			}
			full, _ := cmd.Flags().GetBool("full")
			permissions, _ := cmd.Flags().GetString("permissions")
			keys, _ := cmd.Flags().GetString("keys")
			rate, _ := cmd.Flags().GetString("rate")
			burst, _ := cmd.Flags().GetInt("burst")
			setPermissions, setKeys, setRate := cmd.Flags().Changed("permissions"), cmd.Flags().Changed("keys"), cmd.Flags().Changed("rate")
			if full == (setPermissions || setKeys || setRate) {
				return fmt.Errorf("give --full, or --permissions, --keys and/or --rate")
			}
			if cmd.Flags().Changed("burst") && !setRate {
				return fmt.Errorf("--burst needs --rate")
			}
			text := ""
			if !full {
				rules := map[string]any{}
				if setPermissions {
					rules["permissions"] = splitList(permissions)
				}
				if setKeys {
					rules["keys"] = splitList(keys)
				}
				if setRate {
					limit, period, err := parseRate(rate)
					if err != nil {
						return err
					}
					value := map[string]int64{"limit": limit, "period": period}
					if burst > 0 {
						value["burst"] = int64(burst)
					}
					rules["rate"] = value
				}
				b, err := json.Marshal(rules)
				if err != nil {
					return err
				}
				text = string(b)
			}
			return with(func(ctx context.Context, api serversAPI) error {
				s, err := api.UpsertServer(ctx, &pb.UpsertServerRequest{Address: addr, KeepKey: true, ScopesJson: &text})
				if err != nil {
					return err
				}
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "Access for %s: %s\n", s.GetAddress(), describeScopes(s.GetScopesJson()))
				return err
			})
		}}
	scopes.Flags().Bool("full", false, "full access to the namespace (removes every limit)")
	scopes.Flags().String("permissions", "", "comma-separated: read, write, publish, subscribe (empty: none)")
	scopes.Flags().String("keys", "", "comma-separated key patterns such as 'cache:*'")
	scopes.Flags().String("rate", "", "request limit: <count>/<duration>, such as 100/1s or 600/1m")
	scopes.Flags().Int("burst", 0, "requests allowed at once (default: the count of --rate)")
	parent.AddCommand(scopes)
	list := &cobra.Command{Use: "list [--show-keys]", Short: "List allowed servers (API keys shortened unless --show-keys)", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			show, _ := cmd.Flags().GetBool("show-keys")
			return with(func(ctx context.Context, api serversAPI) error {
				l, err := api.ListServers(ctx, &pb.Empty{})
				if err != nil {
					return err
				}
				var b strings.Builder
				b.WriteString("\nAllowed Remote Servers:\n------------------------\n")
				hashed := false
				for _, s := range l.GetServers() {
					key := s.GetApiKey()
					hashed = hashed || strings.HasPrefix(key, "•")
					if !show {
						key = shortKey(key)
					}
					blocked := ""
					if s.GetStatus() == "blocked" {
						blocked = " [blocked]"
					}
					access := ""
					if s.GetScopesJson() != "" {
						access = " [" + describeScopes(s.GetScopesJson()) + "]"
					}
					fmt.Fprintf(&b, "- %s  (API Key: %s)%s%s\n", s.GetAddress(), key, blocked, access)
				}
				switch {
				case len(l.GetServers()) == 0:
					b.WriteString("(No remote servers allowed yet. Access is currently deny-all.)\n")
				case hashed:
					b.WriteString("(The engine stores only a hash of each key, so keys cannot be shown again. `ssdiskdb server reissue <address>` prints a new one.)\n")
				case !show:
					b.WriteString("(Keys are shortened. Add --show-keys to print them in full.)\n")
				}
				_, err = fmt.Fprintln(cmd.OutOrStdout(), b.String())
				return err
			})
		}}
	list.Flags().Bool("show-keys", false, "print API keys in full")
	parent.AddCommand(list)
	return parent
}
