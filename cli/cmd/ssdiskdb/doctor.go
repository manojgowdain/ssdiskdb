package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/manojgowdain/ssdiskdb/cli/internal/version"
	"github.com/spf13/cobra"
)

// finding is one line of the doctor's report.
type finding struct {
	Status string `json:"status"` // ok, warning or problem
	Check  string `json:"check"`
	Detail string `json:"detail"`
	Fix    string `json:"fix,omitempty"`
}

type findings []finding

func (f *findings) ok(check, format string, args ...any) {
	*f = append(*f, finding{"ok", check, fmt.Sprintf(format, args...), ""})
}
func (f *findings) warn(check, detail, fix string) {
	*f = append(*f, finding{"warning", check, detail, fix})
}
func (f *findings) problem(check, detail, fix string) {
	*f = append(*f, finding{"problem", check, detail, fix})
}

// inContainer tells whether this program runs in a Docker container; tests replace it.
var inContainer = func() bool { return fileExists("/.dockerenv") }

func doctorCommand() *cobra.Command {
	var target engine.Target
	var asJSON bool
	var dir string
	cmd := &cobra.Command{Use: "doctor", Short: "Check this server and say how to fix what is wrong",
		Long: "Checks the engine, disk space, who can connect, the dashboard and backups. It changes nothing.\n" +
			"The exit status is 1 when there is a problem; warnings do not change it.\n" +
			"With a context that has only an API key, it checks the connection.\n" +
			"To read and check every record, use 'ssdiskdb check'.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
			defer cancel()
			var report findings
			if active.URL != "" {
				checkConnection(ctx, &report, active.URL)
			} else {
				port, _ := cmd.Flags().GetInt("dashboard-port")
				checkServer(ctx, &report, target, dashboardDir(dir), port)
			}
			if err := printFindings(cmd, report, asJSON); err != nil {
				return err
			}
			for _, f := range report {
				if f.Status == "problem" {
					return exitCode(1)
				}
			}
			return nil
		}}
	engineFlags(cmd, &target)
	cmd.Flags().BoolVar(&asJSON, "json", false, "print JSON")
	cmd.Flags().Int("dashboard-port", dashboardPort(), "the dashboard's port, or 0 for no dashboard")
	cmd.Flags().StringVar(&dir, "dashboard-dir", "", "the dashboard's data folder (or SSDISKDB_DASHBOARD_DATA_DIR; default ~/.ssdiskdb/dashboard)")
	return cmd
}

func printFindings(cmd *cobra.Command, report findings, asJSON bool) error {
	if asJSON {
		raw, err := json.Marshal(report)
		if err != nil {
			return err
		}
		return printResult(cmd.OutOrStdout(), string(raw))
	}
	marks := map[string]string{"ok": "ok     ", "warning": "WARNING", "problem": "PROBLEM"}
	var b strings.Builder
	counts := map[string]int{}
	for _, f := range report {
		counts[f.Status]++
		fmt.Fprintf(&b, "%s  %-10s %s\n", marks[f.Status], f.Check, f.Detail)
		if f.Fix != "" {
			fmt.Fprintf(&b, "%21sfix: %s\n", "", f.Fix)
		}
	}
	fmt.Fprintf(&b, "\n%d ok, %d to look at, %d to fix\n", counts["ok"], counts["warning"], counts["problem"])
	_, err := fmt.Fprint(cmd.OutOrStdout(), b.String())
	return err
}

func dashboardPort() int {
	if v, err := strconv.Atoi(os.Getenv("SSDISKDB_DASHBOARD_PORT")); err == nil && v > 0 {
		return v
	}
	return 8970
}

func checkServer(ctx context.Context, report *findings, target engine.Target, dir string, dashboard int) {
	api, closeFn, err := openSetup(target)
	var raw *pb.JsonReport
	if err == nil {
		defer func() { _ = closeFn() }()
		first, cancel := context.WithTimeout(ctx, 10*time.Second)
		raw, err = api.Health(first, &pb.Empty{})
		cancel()
	}
	if err != nil {
		engineUnreachable(report, err)
		return
	}
	checkHealth(report, raw.GetJson())
	if l, err := api.GetListeners(ctx, &pb.Empty{}); err != nil {
		report.problem("network", engine.Message(err).Error(), "")
	} else {
		checkListeners(ctx, report, l)
	}
	checkApps(ctx, report, api)
	if dashboard > 0 {
		checkDashboard(report, dir, dashboard)
	}
	checkBackups(ctx, report, api, time.Now())
}

// engineUnreachable says why the admin API did not answer, as far as this computer shows it.
func engineUnreachable(report *findings, err error) {
	port := "8971"
	if v := os.Getenv("SSDISKDB_PORT"); v != "" {
		port = v
	}
	_, healthErr := getHealth("http://127.0.0.1:" + port + "/health")
	switch {
	case errors.Is(err, fs.ErrPermission):
		report.problem("engine", engine.Message(err).Error(), "the engine runs as another user: use sudo ssdiskdb doctor")
	case healthErr == nil:
		report.problem("engine", "it runs on port "+port+", but its admin API cannot be used: "+engine.Message(err).Error(),
			"use sudo if it is a service, or pass --path <its data folder> (and --admin 127.0.0.1:<port> if you changed that port)")
	default:
		report.problem("engine", engine.Message(err).Error(), "start it: ssdiskdb service start (installed as a service), or ssdiskdb start")
		if conn, dialErr := net.DialTimeout("tcp", "127.0.0.1:"+port, time.Second); dialErr == nil {
			_ = conn.Close()
			report.problem("network", "another program uses port "+port, "stop that program, or start SSDiskDB with --port <another port>")
		}
	}
}

func checkHealth(report *findings, raw string) {
	type state struct {
		OK        bool    `json:"ok"`
		Error     string  `json:"error"`
		Reason    string  `json:"reason"`
		LatencyMs float64 `json:"latencyMs"`
		Free      float64 `json:"freeBytes"`
		Total     float64 `json:"totalBytes"`
		MinFree   float64 `json:"minFreeBytes"`
	}
	var h struct {
		Checks struct{ Storage, Disk, TTL, Writable state }
	}
	if err := json.Unmarshal([]byte(raw), &h); err != nil {
		report.problem("engine", "unexpected health report: "+err.Error(), "")
		return
	}
	if s := h.Checks.Storage; s.OK {
		report.ok("engine", "running, storage answers in %.2f ms", s.LatencyMs)
	} else {
		report.problem("engine", "the data files cannot be read: "+s.Error, "take a copy of the data folder, stop the engine, then: ssdiskdb repair")
	}
	disk := h.Checks.Disk
	free := fmt.Sprintf("%s free of %s", formatBytes(disk.Free), formatBytes(disk.Total))
	const more = "delete files on that disk, or make it larger. See what the database uses: ssdiskdb usage"
	switch {
	case !disk.OK:
		report.problem("disk", fmt.Sprintf("%s; writing stops below %s", free, formatBytes(disk.MinFree)), more)
	case disk.Total > 0 && disk.Free < disk.Total/10:
		report.warn("disk", free, more)
	case disk.Total > 0:
		report.ok("disk", "%s", free)
	}
	if w := h.Checks.Writable; !w.OK && disk.OK {
		report.warn("writes", "refused: "+w.Reason, "if nobody meant this: ssdiskdb readonly off")
	}
	if !h.Checks.TTL.OK {
		report.problem("expiry", "expired keys are not being removed", "restart the engine")
	}
}

func checkListeners(ctx context.Context, report *findings, l *pb.Listeners) {
	host := l.GetHttp().GetHost()
	dial := net.JoinHostPort(reachable(host), strconv.Itoa(int(l.GetHttp().GetPort())))
	secure := l.GetHttp().GetTls() && l.GetGrpc().GetTls()
	ip := net.ParseIP(host)
	private := ip != nil && ip.IsPrivate()
	const enable = "turn on TLS (https://ssdiskdb.manojgowda.in/docs/security/tls/), or listen on this machine only: --host 127.0.0.1"
	switch {
	case secure:
		checkCertificate(ctx, report, dial, time.Now())
	case loopback(host):
		report.ok("network", "only programs on this machine can connect")
	case inContainer():
		report.ok("network", "the container's published ports decide who can connect; without TLS, publish them on 127.0.0.1 or a private address only")
	case private:
		report.ok("network", "machines on the private network of %s can connect, without encryption", host)
	default:
		report.warn("network", "other machines can connect without encryption: API keys and data can be read on the way", enable)
	}
	if r := l.GetResp(); r != nil && !r.GetPassword() && !loopback(r.GetHost()) && !inContainer() {
		report.problem("redis", "the Redis port is open to other machines without a password", "set SSDISKDB_RESP_PASSWORD, or SSDISKDB_RESP_HOST=127.0.0.1")
	}
	scheme := "http"
	if l.GetHttp().GetTls() {
		scheme = "https"
	}
	body, err := getHealthWith(scheme+"://"+dial+"/health", ownCertificate)
	if err != nil {
		report.problem("http", "the HTTP API does not answer on "+dial+": "+err.Error(), "restart the engine")
		return
	}
	var reply struct {
		Version string `json:"server_version"`
	}
	_ = json.Unmarshal([]byte(body), &reply)
	if reply.Version != "" && reply.Version != version.Version {
		report.warn("version", fmt.Sprintf("the engine that runs is %s, this command is %s", reply.Version, version.Version),
			"restart the engine to run the installed version")
	} else {
		report.ok("version", "%s", version.Version)
	}
}

// ownCertificate accepts any certificate: these checks go to this machine's own
// address, whose certificate is made out to the public name. No secret is sent.
var ownCertificate = &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: true} //nolint:gosec // see above

func getHealthWith(address string, config *tls.Config) (string, error) {
	transport := &http.Transport{TLSClientConfig: config}
	defer transport.CloseIdleConnections()
	return getHealthFrom(&http.Client{Timeout: 3 * time.Second, Transport: transport}, address)
}

func checkCertificate(ctx context.Context, report *findings, dial string, now time.Time) {
	limited, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	conn, err := (&tls.Dialer{Config: ownCertificate}).DialContext(limited, "tcp", dial)
	if err != nil {
		report.problem("tls", "no TLS answer on "+dial+": "+err.Error(), "restart the engine")
		return
	}
	defer func() { _ = conn.Close() }()
	expires := conn.(*tls.Conn).ConnectionState().PeerCertificates[0].NotAfter
	days := int(expires.Sub(now).Hours() / 24)
	const renew = "renew it, set the new one, then restart the engine (https://ssdiskdb.manojgowda.in/docs/security/tls/)"
	switch {
	case !now.Before(expires):
		report.problem("tls", "the certificate expired on "+expires.Format(time.DateOnly), renew)
	case days < 14:
		report.warn("tls", fmt.Sprintf("the certificate expires in %d days", days), renew)
	default:
		report.ok("tls", "connections are encrypted; the certificate is valid until %s", expires.Format(time.DateOnly))
	}
}

func checkApps(ctx context.Context, report *findings, api setupAPI) {
	list, err := api.ListServers(ctx, &pb.Empty{})
	if err != nil {
		report.problem("apps", engine.Message(err).Error(), "")
		return
	}
	if len(list.GetServers()) == 0 {
		report.warn("apps", "none may connect yet", "ssdiskdb setup")
		return
	}
	report.ok("apps", "%d may connect", len(list.GetServers()))
}

func checkDashboard(report *findings, dir string, port int) {
	if _, err := getHealth(fmt.Sprintf("http://127.0.0.1:%d/healthz", port)); err != nil {
		report.warn("dashboard", fmt.Sprintf("does not answer on port %d", port), "ssdiskdb service start; if you use no dashboard, add --dashboard-port 0")
		return
	}
	db, _, err := openAccounts(dir)
	if err != nil {
		report.warn("dashboard", "answers, but its accounts cannot be read: "+err.Error(), "")
		return
	}
	defer func() { _ = db.Close() }()
	var admins int
	if err := db.QueryRow("SELECT COUNT(*) FROM admin_account").Scan(&admins); err != nil {
		report.warn("dashboard", "answers, but its accounts cannot be read: "+err.Error(), "")
	} else if admins == 0 {
		report.warn("dashboard", "nobody can sign in yet", "ssdiskdb setup")
	} else {
		report.ok("dashboard", "answers on port %d", port)
	}
}

func checkBackups(ctx context.Context, report *findings, api backupsAPI, now time.Time) {
	res, err := api.ManageBackups(ctx, &pb.ManageBackupsRequest{Action: "list", InputJson: "{}"})
	if err != nil {
		report.problem("backups", engine.Message(err).Error(), "")
		return
	}
	var o backupOverview
	if err := json.Unmarshal([]byte(res.GetJson()), &o); err != nil {
		report.problem("backups", "unexpected backup list: "+err.Error(), "")
		return
	}
	s := o.Schedule
	last, lastErr := time.Parse(time.RFC3339, s.LastRunAt)
	const daily = "ssdiskdb backups schedule --every 1440 --keep 7"
	switch {
	case o.StorageError != "":
		report.problem("backups", "the connected storage does not answer: "+o.StorageError, "check its keys and address: ssdiskdb backups connect")
	case s.Enabled && s.LastError != "":
		report.problem("backups", "the last scheduled backup failed: "+s.LastError, "after fixing the cause: ssdiskdb backups create")
	case !s.Enabled && len(o.Backups) == 0:
		report.warn("backups", "there are none", daily)
	case !s.Enabled:
		report.warn("backups", fmt.Sprintf("%d kept, but no new ones are made", len(o.Backups)), daily)
	case lastErr == nil && now.Sub(last) > 2*time.Duration(s.IntervalMinutes)*time.Minute:
		report.warn("backups", "the last scheduled one is from "+last.Format(time.DateOnly), "ssdiskdb backups create, and keep the engine running")
	default:
		where := "on this server's disk only; to survive its loss: ssdiskdb backups connect"
		if o.Storage != nil && s.Upload {
			where = "and copied to " + o.Storage.Bucket
		}
		report.ok("backups", "every %d min, %d kept, %s", s.IntervalMinutes, len(o.Backups), where)
	}
}

// checkConnection is the doctor of a context with only an API key.
func checkConnection(ctx context.Context, report *findings, address string) {
	client, err := ssdiskdb.New(address)
	if err != nil {
		report.problem("address", err.Error(), "")
		return
	}
	defer func() { _ = client.Close() }()
	start := time.Now()
	if err := client.Heartbeat(ctx); err != nil {
		fix := "is the server running, and may this computer reach its port?"
		if errors.Is(err, ssdiskdb.ErrAuthentication) {
			fix = "on the server: ssdiskdb server reissue <app>, then save the new address with 'ssdiskdb context add'"
		}
		report.problem("connection", err.Error(), fix)
		return
	}
	first := time.Since(start)
	start = time.Now()
	if err := client.Heartbeat(ctx); err != nil {
		report.problem("connection", "the second request failed: "+err.Error(), "")
		return
	}
	report.ok("connection", "the key works; connecting took %.1f ms, the next request %.1f ms (keep one connection open in your app)",
		milliseconds(first), milliseconds(time.Since(start)))
	if openText(address) {
		report.warn("network", "this connection is not encrypted: the key and data can be read on the way", "turn on TLS on the server: https://ssdiskdb.manojgowda.in/docs/security/tls/")
	}
}

func milliseconds(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }

// openText tells whether an address goes without TLS to a machine outside this
// computer and private networks.
func openText(address string) bool {
	u, err := url.Parse(address)
	if err != nil {
		return false
	}
	ip := net.ParseIP(u.Hostname())
	if loopback(u.Hostname()) || (ip != nil && ip.IsPrivate()) {
		return false
	}
	return strings.HasSuffix(u.Scheme, "http") || u.Query().Get("tls") == "false"
}
