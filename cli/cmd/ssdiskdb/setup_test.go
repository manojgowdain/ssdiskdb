package main

import (
	"context"
	"errors"
	"net"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/contexts"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
)

type fakeSetup struct {
	fakeServers
	fakeBackups
	health    string
	listeners *pb.Listeners
}

func (f *fakeSetup) Health(context.Context, *pb.Empty, ...grpc.CallOption) (*pb.JsonReport, error) {
	return &pb.JsonReport{Json: f.health}, nil
}
func (f *fakeSetup) GetListeners(context.Context, *pb.Empty, ...grpc.CallOption) (*pb.Listeners, error) {
	return f.listeners, nil
}

func listeners(host string, tls bool) *pb.Listeners {
	return &pb.Listeners{Http: &pb.HttpListener{Host: host, Port: 8971, Tls: tls}, Grpc: &pb.GrpcListener{Port: 8972, Tls: tls}}
}

// fakeEngine makes setup and doctor use a new server without backups or apps.
func fakeEngine(t *testing.T) (fake *fakeSetup, checked *[]string) {
	t.Helper()
	fake = &fakeSetup{listeners: listeners("127.0.0.1", false)}
	fake.replies = map[string]string{"list": `{"directory":"/data/backups","schedule":{"enabled":false},"backups":[]}`}
	checked = &[]string{}
	oldOpen, oldCheck, oldContainer := openSetup, checkAddress, inContainer
	openSetup = func(engine.Target) (setupAPI, func() error, error) { return fake, func() error { return nil }, nil }
	checkAddress = func(_ context.Context, address string) error { *checked = append(*checked, address); return nil }
	inContainer = func() bool { return false }
	t.Cleanup(func() { openSetup, checkAddress, inContainer = oldOpen, oldCheck, oldContainer })
	return fake, checked
}

func TestSetupDoesWhatIsMissing(t *testing.T) {
	fake, checked := fakeEngine(t)
	dir := newDashboardDir(t)
	out, err := runCLI(t, "shop\nana\nyes\n", "setup", "--dashboard-dir", dir)
	if err != nil {
		t.Fatal(err, out)
	}
	want := "ssdiskdb://ssdb_0123456789abcdef0123456789abcdef@127.0.0.1:8972/shop"
	if !strings.Contains(out, want) || !reflect.DeepEqual(*checked, []string{want}) {
		t.Errorf("address: %s\nchecked %q", out, *checked)
	}
	if len(fake.calls) != 2 || fake.calls[1].GetAction() != "schedule" || !strings.Contains(fake.calls[1].GetInputJson(), `"intervalMinutes":1440,"keep":7`) {
		t.Errorf("backups: %v", fake.calls)
	}
	_, after, _ := strings.Cut(out, "sign in as ana with password ")
	password, _, _ := strings.Cut(after, " ")
	if len(password) < 20 || !checkPassword(password, query(t, dir, "SELECT password_hash FROM admin_account WHERE username='ana'")) {
		t.Errorf("the printed password does not work: %s", out)
	}

	// Again: nothing that exists is replaced.
	fake.replies["list"] = `{"schedule":{"enabled":true},"backups":[]}`
	before := query(t, dir, "SELECT password_hash FROM admin_account")
	out, err = runCLI(t, "", "setup", "shop", "--dashboard-dir", dir)
	if err != nil || !strings.Contains(out, "already exists") || len(fake.servers) != 1 || len(fake.calls) != 3 || query(t, dir, "SELECT password_hash FROM admin_account") != before {
		t.Errorf("second run: %v %s", err, out)
	}
}

func TestSetupStopsWithoutChanges(t *testing.T) {
	for _, c := range []struct {
		stdin string
		args  []string
		want  string
	}{
		{"", nil, "nothing was changed"},
		{"shop\nana\n", nil, "nothing was changed"}, // the last question is not answered
		{"", []string{"a/b"}, "cannot be an app's name"},
		{"", []string{"local"}, "cannot be an app's name"},
		{"shop\nbad name\n", nil, "username may only contain"},
	} {
		fake, _ := fakeEngine(t)
		dir := newDashboardDir(t)
		out, err := runCLI(t, c.stdin, append([]string{"setup", "--dashboard-dir", dir}, c.args...)...)
		if err == nil || !strings.Contains(err.Error(), c.want) || len(fake.servers) != 0 || len(fake.calls) != 1 || query(t, dir, "SELECT COUNT(*) FROM admin_account") != "0" {
			t.Errorf("%q %q: %v %s", c.stdin, c.args, err, out)
		}
	}
}

func TestAppAddress(t *testing.T) {
	for _, c := range []struct {
		l    *pb.Listeners
		want string
	}{
		{listeners("127.0.0.1", false), "ssdiskdb://k@127.0.0.1:8972/a"},
		{listeners("0.0.0.0", false), "ssdiskdb://k@127.0.0.1:8972/a"},
		{listeners("::", false), "ssdiskdb://k@127.0.0.1:8972/a"},
		{listeners("10.0.0.5", false), "ssdiskdb://k@10.0.0.5:8972/a?tls=false"},
		{listeners("0.0.0.0", true), "ssdiskdb://k@<your-domain>:8972/a"},
	} {
		if got := appAddress(c.l, "k", "a"); got != c.want {
			t.Errorf("%s, want %s", got, c.want)
		}
	}
}

// has tells whether the report has a line with this status whose text contains want.
func has(report findings, status, check, want string) bool {
	for _, f := range report {
		if f.Status == status && f.Check == check && strings.Contains(f.Detail+" "+f.Fix, want) {
			return true
		}
	}
	return false
}

func TestDoctorHealth(t *testing.T) {
	const good = `"storage":{"ok":true,"latencyMs":0.1},"ttl":{"ok":true}`
	for _, c := range []struct{ checks, status, check, want string }{
		{good + `,"disk":{"ok":true,"freeBytes":50,"totalBytes":100},"writable":{"ok":true}`, "ok", "disk", ""},
		{good + `,"disk":{"ok":true,"freeBytes":5,"totalBytes":100},"writable":{"ok":true}`, "warning", "disk", "ssdiskdb usage"},
		{good + `,"disk":{"ok":false,"freeBytes":5,"totalBytes":100,"minFreeBytes":10},"writable":{"ok":false,"reason":"disk"}`, "problem", "disk", "writing stops"},
		{good + `,"disk":{"ok":true},"writable":{"ok":false,"reason":"maintenance"}`, "warning", "writes", "readonly off"},
		{`"storage":{"ok":false,"error":"torn"},"disk":{"ok":true},"ttl":{"ok":false},"writable":{"ok":true}`, "problem", "engine", "torn"},
		{`"storage":{"ok":false},"disk":{"ok":true},"ttl":{"ok":false},"writable":{"ok":true}`, "problem", "expiry", ""},
	} {
		var report findings
		checkHealth(&report, `{"checks":{`+c.checks+`}}`)
		if !has(report, c.status, c.check, c.want) {
			t.Errorf("%s\n%+v", c.checks, report)
		}
	}
}

func TestDoctorNetwork(t *testing.T) {
	fakeEngine(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // nothing here may wait for a network
	redis := listeners("127.0.0.1", false)
	redis.Resp = &pb.RespListener{Host: "0.0.0.0", Port: 6379}
	for _, c := range []struct {
		l                   *pb.Listeners
		status, check, want string
	}{
		{listeners("127.0.0.1", false), "ok", "network", "only programs on this machine"},
		{listeners("0.0.0.0", false), "warning", "network", "turn on TLS"},
		{listeners("127.0.0.1", true), "problem", "tls", "no TLS answer"},
		{redis, "problem", "redis", "without a password"},
	} {
		c.l.Http.Port = 1 // nothing listens there
		var report findings
		checkListeners(ctx, &report, c.l)
		if !has(report, c.status, c.check, c.want) || !has(report, "problem", "http", "does not answer") {
			t.Errorf("%v: %+v", c.l, report)
		}
	}
	inContainer = func() bool { return true }
	var report findings
	open := listeners("0.0.0.0", false)
	open.Http.Port = 1
	checkListeners(ctx, &report, open)
	if !has(report, "ok", "network", "published ports") {
		t.Errorf("container: %+v", report)
	}
}

func TestDoctorBackups(t *testing.T) {
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	for _, c := range []struct{ list, status, want string }{
		{`{"schedule":{"enabled":false},"backups":[]}`, "warning", "there are none"},
		{`{"schedule":{"enabled":false},"backups":[{"name":"a"}]}`, "warning", "no new ones"},
		{`{"schedule":{"enabled":true,"intervalMinutes":1440,"lastRunAt":"2026-12-25T01:00:00Z"},"backups":[{"name":"a"}]}`, "ok", "this server's disk only"},
		{`{"schedule":{"enabled":true,"intervalMinutes":1440,"lastRunAt":"2026-12-20T01:00:00Z"},"backups":[]}`, "warning", "2026-12-20"},
		{`{"schedule":{"enabled":true,"intervalMinutes":60,"lastError":"disk full"},"backups":[]}`, "problem", "disk full"},
		{`{"schedule":{"enabled":true,"intervalMinutes":60,"upload":true},"storage":{"bucket":"b1"},"backups":[]}`, "ok", "copied to b1"},
		{`{"schedule":{"enabled":true},"storage":{"bucket":"b1"},"storageError":"403","backups":[]}`, "problem", "403"},
	} {
		var report findings
		checkBackups(context.Background(), &report, &fakeBackups{replies: map[string]string{"list": c.list}}, now)
		if len(report) != 1 || !has(report, c.status, "backups", c.want) {
			t.Errorf("%s\n%+v", c.list, report)
		}
	}
}

func TestDoctorWithoutAnEngine(t *testing.T) {
	old := openSetup
	openSetup = func(engine.Target) (setupAPI, func() error, error) { return nil, nil, errors.New("no token") }
	defer func() { openSetup = old }()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			_ = conn.Close()
		}
	}()
	defer func() { _ = l.Close() }()
	t.Setenv("SSDISKDB_PORT", strconv.Itoa(l.Addr().(*net.TCPAddr).Port))
	out, err := runCLI(t, "", "doctor")
	var exit exitCode
	if !errors.As(err, &exit) || exit != 1 || !strings.Contains(out, "service start") || !strings.Contains(out, "another program uses port") {
		t.Errorf("%v %s", err, out)
	}
}

func TestOpenText(t *testing.T) {
	for address, want := range map[string]bool{
		"ssdiskdb://k@db.example.com/a":                false,
		"ssdiskdb://k@db.example.com:8972/a?tls=false": true,
		"ssdiskdb+http://k@db.example.com:8971/a":      true,
		"ssdiskdb+https://k@db.example.com/a":          false,
		"ssdiskdb+http://k@127.0.0.1:8971/a":           false,
		"ssdiskdb://k@192.168.1.4:8972/a?tls=false":    false,
		"ssdiskdb://k@203.0.113.9:8972/a?tls=false":    true,
	} {
		if openText(address) != want {
			t.Errorf("%s: want %v", address, want)
		}
	}
}

func TestDashboardTunnel(t *testing.T) {
	ssh := contexts.Context{SSH: "me@db1", Docker: "box", Sudo: true}
	if got := tunnel(ssh, "127.0.0.1:9000", "127.0.0.1:8970"); !reflect.DeepEqual(got, []string{"ssh", "-N", "-o", "ExitOnForwardFailure=yes", "-L", "127.0.0.1:9000:127.0.0.1:8970", "--", "me@db1"}) {
		t.Errorf("%q", got)
	}
	if got := onHost(ssh, "docker", "port", "box"); !reflect.DeepEqual(got, []string{"ssh", "-T", "--", "me@db1", "sudo -n docker port box"}) {
		t.Errorf("%q", got)
	}
	for out, want := range map[string]string{"0.0.0.0:80\n[::]:80\n": "127.0.0.1:80", "127.0.0.1:8970\r\n": "127.0.0.1:8970", "10.0.0.2:1\n": "10.0.0.2:1", "\n": ""} {
		if got, err := publishedAddress(out); got != want || (err == nil) != (want != "") {
			t.Errorf("%q: %q %v", out, got, err)
		}
	}
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = taken.Close() }()
	port := taken.Addr().(*net.TCPAddr).Port
	if got := freePort(port); got == port || got == 0 {
		t.Errorf("port %d is taken, got %d", port, got)
	}
}

func TestNewCommandsAndContexts(t *testing.T) {
	ran := remote(t, "prod")
	for _, c := range []struct{ args, want string }{
		{"--context shop setup", "has only an API key"},
		{"--context shop dashboard", "has only an API key"},
	} {
		if _, err := runCLI(t, "", strings.Fields(c.args)...); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", c.args, err)
		}
	}
	_, _ = runCLI(t, "", "setup", "my-app")
	_, _ = runCLI(t, "", "doctor")
	if len(*ran) != 2 || (*ran)[0][4] != "ssdiskdb setup my-app" || (*ran)[1][4] != "ssdiskdb doctor" {
		t.Errorf("ran %q", *ran)
	}
}
