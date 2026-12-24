package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"google.golang.org/grpc"
)

// setupAPI is the part of the engine admin API that setup and doctor use.
type setupAPI interface {
	backupsAPI
	Health(ctx context.Context, in *pb.Empty, opts ...grpc.CallOption) (*pb.JsonReport, error)
	GetListeners(ctx context.Context, in *pb.Empty, opts ...grpc.CallOption) (*pb.Listeners, error)
	ListServers(ctx context.Context, in *pb.Empty, opts ...grpc.CallOption) (*pb.ServerList, error)
	UpsertServer(ctx context.Context, in *pb.UpsertServerRequest, opts ...grpc.CallOption) (*pb.Server, error)
}

// openSetup connects to the engine; tests replace it.
var openSetup = func(t engine.Target) (setupAPI, func() error, error) {
	c, err := engine.Open(t)
	if err != nil {
		return nil, nil, err
	}
	return c, c.Close, nil
}

// checkAddress connects with a new address once; tests replace it.
var checkAddress = func(ctx context.Context, address string) error {
	client, err := ssdiskdb.New(address)
	if err != nil {
		return err
	}
	defer func() { _ = client.Close() }()
	return client.Heartbeat(ctx)
}

var appName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// asker asks questions on standard error; an empty answer takes the default.
type asker struct {
	in  *bufio.Reader
	out io.Writer
	yes bool // --yes: take every default
}

func (a asker) ask(question, def string) (string, error) {
	if a.yes {
		return def, nil
	}
	_, _ = fmt.Fprintf(a.out, "%s [%s]: ", question, def)
	line, err := a.in.ReadString('\n')
	line = strings.TrimSpace(line)
	if err != nil && line == "" {
		return "", errors.New("no answer; nothing was changed. Add --yes to accept the defaults")
	}
	if line == "" {
		return def, nil
	}
	return line, nil
}

func (a asker) confirm(question string) (bool, error) {
	for {
		answer, err := a.ask(question+" (yes/no)", "yes")
		if err != nil {
			return false, err
		}
		switch strings.ToLower(answer) {
		case "y", "yes":
			return true, nil
		case "n", "no":
			return false, nil
		}
	}
}

// reachable is the host a program on the engine's own machine connects to.
func reachable(host string) string {
	if ip := net.ParseIP(host); host == "" || (ip != nil && ip.IsUnspecified()) {
		return "127.0.0.1"
	}
	return host
}

func loopback(host string) bool {
	ip := net.ParseIP(host)
	return host == "localhost" || (ip != nil && ip.IsLoopback())
}

// appAddress is the connection address of an app on the engine's own machine.
// With TLS the name must match the certificate, which only the owner knows.
func appAddress(l *pb.Listeners, key, app string) string {
	host, query := reachable(l.GetHttp().GetHost()), ""
	if l.GetGrpc().GetTls() {
		host = "<your-domain>"
	} else if !loopback(host) {
		query = "?tls=false"
	}
	return "ssdiskdb://" + url.PathEscape(key) + "@" + net.JoinHostPort(host, strconv.Itoa(int(l.GetGrpc().GetPort()))) + "/" + app + query
}

func setupCommand() *cobra.Command {
	var target engine.Target
	var yes bool
	var dir string
	cmd := &cobra.Command{Use: "setup [app]", Short: "Set up a new server: an app with its key, the dashboard account and daily backups",
		Long: "Asks for what is still missing on this server, does it, and prints the connection address for your app.\n" +
			"Running it again changes nothing that exists; use it to add another app.",
		Args: cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			api, closeFn, err := openSetup(target)
			if err != nil {
				return fmt.Errorf("%w\nsee what is wrong with: ssdiskdb doctor", engine.Message(err))
			}
			defer func() { _ = closeFn() }()
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute) // somebody is typing
			defer cancel()
			err = runSetup(ctx, cmd, api, args, dashboardDir(dir), yes)
			if err != nil {
				return engine.Message(err)
			}
			return nil
		}}
	engineFlags(cmd, &target)
	cmd.Flags().BoolVar(&yes, "yes", false, "ask nothing: take the defaults")
	cmd.Flags().StringVar(&dir, "dashboard-dir", "", "the dashboard's data folder (or SSDISKDB_DASHBOARD_DATA_DIR; default ~/.ssdiskdb/dashboard)")
	return cmd
}

func runSetup(ctx context.Context, cmd *cobra.Command, api setupAPI, args []string, dir string, yes bool) error {
	a := asker{bufio.NewReader(adminPasswordInput), cmd.ErrOrStderr(), yes}
	servers, err := api.ListServers(ctx, &pb.Empty{})
	if err != nil {
		return err
	}
	listeners, err := api.GetListeners(ctx, &pb.Empty{})
	if err != nil {
		return err
	}
	report, err := api.ManageBackups(ctx, &pb.ManageBackupsRequest{Action: "list", InputJson: "{}"})
	if err != nil {
		return err
	}
	var backups backupOverview
	if err := json.Unmarshal([]byte(report.GetJson()), &backups); err != nil {
		return err
	}

	// Every question first, so that stopping halfway changes nothing.
	app := ""
	if len(args) == 1 {
		app = args[0]
	} else if app, err = a.ask("Name of your app", "my-app"); err != nil {
		return err
	}
	if !appName.MatchString(app) || strings.EqualFold(app, "local") {
		return fmt.Errorf("%q cannot be an app's name: use letters, digits, '.', '_' and '-'", app)
	}
	exists := false
	for _, s := range servers.GetServers() {
		exists = exists || s.GetAddress() == app
	}
	// The dashboard creates this file; without it no dashboard has run here.
	accounts, _, accountsErr := openAccounts(dir)
	admin := ""
	if accountsErr == nil {
		defer func() { _ = accounts.Close() }()
		var count int
		if err := accounts.QueryRow("SELECT COUNT(*) FROM admin_account").Scan(&count); err != nil {
			return err
		}
		if count == 0 {
			if admin, err = a.ask("Username for the dashboard", "admin"); err != nil {
				return err
			}
			if err := validateUsername(admin); err != nil {
				return err
			}
		}
	}
	schedule := false
	if !backups.Schedule.Enabled {
		if schedule, err = a.confirm("Back up every day and keep the last 7"); err != nil {
			return err
		}
	}

	out := cmd.OutOrStdout()
	say := func(format string, args ...any) { _, _ = fmt.Fprintf(out, format+"\n", args...) }
	if schedule {
		next, _ := json.Marshal(map[string]any{"schedule": backupSchedule{Enabled: true, IntervalMinutes: 24 * 60, Keep: 7}})
		if _, err := api.ManageBackups(ctx, &pb.ManageBackupsRequest{Action: "schedule", InputJson: string(next)}); err != nil {
			return err
		}
		say("Backups: every day, keeping 7, in %s", backups.Directory)
	}
	if admin != "" {
		password := rand.Text()
		if _, err := saveAdmin(accounts, admin, password, false); err != nil {
			return err
		}
		say("Dashboard: sign in as %s with password %s (shown only now)", admin, password)
	} else if accountsErr != nil {
		say("Dashboard: it has not run here yet. Start it, then run setup again to create its account.")
	}
	if exists {
		say("App: %s already exists, and its key cannot be shown again. For a new key: ssdiskdb server reissue %s", app, app)
		return nil
	}
	server, err := api.UpsertServer(ctx, &pb.UpsertServerRequest{Address: app})
	if err != nil {
		return err
	}
	address := appAddress(listeners, server.GetApiKey(), app)
	say("App: %s may connect. Its address holds the key and is shown only now:\n\n  %s\n", app, address)
	if inContainer() {
		say("That is inside this container. From this computer it is the same with the published port;\n" +
			"from another container in the same Compose file use the service name as host and add ?tls=false.\n")
	}
	if listeners.GetGrpc().GetTls() {
		return nil
	}
	check, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := checkAddress(check, address); err != nil {
		return fmt.Errorf("the app was added, but connecting with its address failed: %w", err)
	}
	say("Checked: the address works.")
	return nil
}
