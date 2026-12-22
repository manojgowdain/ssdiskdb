package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
)

type fakeBackups struct {
	calls   []*pb.ManageBackupsRequest
	replies map[string]string
}

func (f *fakeBackups) ManageBackups(_ context.Context, in *pb.ManageBackupsRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	f.calls = append(f.calls, in)
	reply, ok := f.replies[in.GetAction()]
	if !ok {
		reply = "null"
	}
	return &pb.JsonReport{Json: reply}, nil
}

func (f *fakeBackups) input(t *testing.T, i int) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(f.calls[i].GetInputJson()), &m); err != nil {
		t.Fatalf("input %q: %v", f.calls[i].GetInputJson(), err)
	}
	return m
}

func runBackups(t *testing.T, fake *fakeBackups, args ...string) (string, error) {
	t.Helper()
	oldOpen, oldArgs := openBackups, os.Args
	openBackups = func(engine.Target) (backupsAPI, func() error, error) { return fake, func() error { return nil }, nil }
	os.Args = append([]string{"ssdiskdb", "backups"}, args...)
	defer func() { openBackups, os.Args = oldOpen, oldArgs }()
	var out bytes.Buffer
	err := run(&out)
	return out.String(), err
}

const overview = `{"directory":"/data/backups","schedule":{"enabled":true,"intervalMinutes":60,"keep":7,"upload":true,"encrypted":false,"lastRunAt":"2026-12-22T10:00:00Z"},
"storage":{"endpoint":"http://127.0.0.1:9000","bucket":"ssdb","region":"us-east-1"},
"backups":[{"name":"ssdiskdb-b.ssdbak","bytes":2048,"places":["local","remote"],"encrypted":true},{"name":"old.ssdbak","bytes":10,"places":["remote"]},{"name":"bad.ssdbak","bytes":5,"places":["local"],"error":"not a backup"}]}`

func TestBackupsListText(t *testing.T) {
	fake := &fakeBackups{replies: map[string]string{"list": overview}}
	for _, args := range [][]string{{}, {"list"}} {
		out, err := runBackups(t, fake, args...)
		if err != nil {
			t.Fatal(err)
		}
		want := "Backups in /data/backups and ssdb (127.0.0.1:9000)\n\n" +
			"  ssdiskdb-b.ssdbak     2.0 KB  here + storage  (encrypted)\n" +
			"  old.ssdbak       10 B  storage\n" +
			"  bad.ssdbak        5 B  here  (damaged: not a backup)\n\n" +
			"Schedule: every 60 min, keeping 7, uploaded. It runs while 'ssdiskdb start' or the service runs.\n" +
			"Last scheduled backup: 2026-12-22T10:00:00Z\n"
		if out != want {
			t.Fatalf("list output:\n%s\nwant:\n%s", out, want)
		}
	}
	empty := &fakeBackups{replies: map[string]string{"list": `{"directory":"/d","schedule":{"enabled":false},"backups":[]}`}}
	out, _ := runBackups(t, empty)
	if out != "Backups in /d\n\n  None yet. Take one with: ssdiskdb backups create\n\nSchedule: off\n" {
		t.Fatalf("empty list = %q", out)
	}
}

func TestBackupsCreateUploadFetchDelete(t *testing.T) {
	t.Setenv("SSDISKDB_BACKUP_PASSPHRASE", "a long passphrase")
	fake := &fakeBackups{replies: map[string]string{"create": `{"name":"ssdiskdb-x.ssdbak","records":2,"bytes":3072}`}}
	out, err := runBackups(t, fake, "create", "--encrypt", "--upload")
	if err != nil || out != "Backup ssdiskdb-x.ssdbak: 2 records, 3.0 KB, uploaded\n" {
		t.Fatalf("create = %q, %v", out, err)
	}
	if in := fake.input(t, 0); in["passphrase"] != "a long passphrase" || in["upload"] != true {
		t.Fatalf("create input = %v", in)
	}
	for _, c := range []struct {
		args         []string
		want, action string
	}{
		{[]string{"upload", "a.ssdbak"}, "Uploaded a.ssdbak\n", "upload"},
		{[]string{"fetch", "a.ssdbak"}, "Fetched a.ssdbak\n", "fetch"},
		{[]string{"delete", "a.ssdbak", "--yes", "--remote"}, "Deleted a.ssdbak\n", "delete"},
	} {
		out, err := runBackups(t, fake, c.args...)
		if err != nil || out != c.want || fake.calls[len(fake.calls)-1].GetAction() != c.action {
			t.Fatalf("%v = %q, %v", c.args, out, err)
		}
	}
	if in := fake.input(t, len(fake.calls)-1); in["name"] != "a.ssdbak" || in["place"] != "remote" {
		t.Fatalf("delete input = %v", in)
	}
	calls := len(fake.calls)
	if _, err := runBackups(t, fake, "delete", "a.ssdbak"); err == nil || !strings.Contains(err.Error(), "from this server for good. Add --yes to confirm.") {
		t.Fatalf("delete without --yes: %v", err)
	}
	if _, err := runBackups(t, fake, "upload"); err == nil || !strings.Contains(err.Error(), "Usage: ssdiskdb backups upload <name>") {
		t.Fatalf("upload without a name: %v", err)
	}
	if len(fake.calls) != calls {
		t.Fatal("a refused command reached the engine")
	}
}

func TestBackupsRestoreConfirms(t *testing.T) {
	t.Setenv("SSDISKDB_BACKUP_PASSPHRASE", "")
	fake := &fakeBackups{replies: map[string]string{"restore": `{"restored":2,"mode":"merge","safetyBackup":"before-restore-1.ssdbak"}`}}
	if _, err := runBackups(t, fake, "restore", "a.ssdbak"); err == nil || !strings.Contains(err.Error(), "This replaces all current data with a.ssdbak. Add --yes to confirm.") {
		t.Fatalf("restore without --yes: %v", err)
	}
	out, err := runBackups(t, fake, "restore", "a.ssdbak", "--yes", "--merge")
	if err != nil || out != "Restored 2 records (merge). The data from before is in before-restore-1.ssdbak\n" {
		t.Fatalf("restore = %q, %v", out, err)
	}
	if c := fake.calls[0]; !c.GetConfirmed() || fake.input(t, 0)["mode"] != "merge" {
		t.Fatalf("restore call = %v", c)
	}
}

func TestBackupsSchedule(t *testing.T) {
	fake := &fakeBackups{replies: map[string]string{"list": `{"schedule":{"enabled":false,"intervalMinutes":60,"keep":5,"upload":false}}`}}
	out, err := runBackups(t, fake, "schedule", "--every", "30", "--upload")
	if err != nil || out != "Backing up every 30 min, keeping 5, while the server runs.\n" {
		t.Fatalf("schedule = %q, %v", out, err)
	}
	s := fake.input(t, 1)["schedule"].(map[string]any)
	if s["enabled"] != true || s["intervalMinutes"] != float64(30) || s["keep"] != float64(5) || s["upload"] != true {
		t.Fatalf("schedule input = %v", s)
	}
	out, err = runBackups(t, fake, "schedule", "--off")
	if err != nil || out != "Scheduled backups are off.\n" || fake.input(t, 3)["schedule"].(map[string]any)["enabled"] != false {
		t.Fatalf("schedule --off = %q, %v", out, err)
	}
	if _, err := runBackups(t, fake, "schedule", "--every", "ten"); err == nil || !strings.Contains(err.Error(), "--every needs a whole number") {
		t.Fatalf("schedule --every ten: %v", err)
	}
}

func TestBackupsConnectReadsKeysFromEnvironment(t *testing.T) {
	t.Setenv("AWS_ACCESS_KEY_ID", "")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "")
	fake := &fakeBackups{}
	if _, err := runBackups(t, fake, "connect", "--endpoint", "http://127.0.0.1:9000", "--region", "us-east-1", "--bucket", "b"); err == nil || !strings.Contains(err.Error(), "set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY") {
		t.Fatalf("connect without keys: %v", err)
	}
	t.Setenv("AWS_ACCESS_KEY_ID", "id")
	t.Setenv("AWS_SECRET_ACCESS_KEY", "secret")
	if _, err := runBackups(t, fake, "connect", "--endpoint", "http://x"); err == nil || !strings.Contains(err.Error(), "--region is required") {
		t.Fatalf("connect without --region: %v", err)
	}
	out, err := runBackups(t, fake, "connect", "--endpoint", "http://127.0.0.1:9000", "--region", "us-east-1", "--bucket", "b", "--folder", "prod")
	if err != nil || out != "Connected to b. The keys can write, list and delete.\n" {
		t.Fatalf("connect = %q, %v", out, err)
	}
	s := fake.input(t, 0)["storage"].(map[string]any)
	if s["endpoint"] != "http://127.0.0.1:9000" || s["prefix"] != "prod" || s["accessKeyId"] != "id" || s["secretAccessKey"] != "secret" {
		t.Fatalf("connect input = %v", s)
	}
	if _, ok := s["sessionToken"]; ok {
		t.Fatalf("no AWS_SESSION_TOKEN, but a token was sent: %v", s)
	}
	// AWS S3 needs only the region; temporary keys bring a session token.
	t.Setenv("AWS_SESSION_TOKEN", "token")
	if _, err := runBackups(t, fake, "connect", "--region", "eu-west-1", "--bucket", "b", "--addressing", "path"); err != nil {
		t.Fatalf("connect to AWS by region: %v", err)
	}
	s = fake.input(t, 1)["storage"].(map[string]any)
	if _, ok := s["endpoint"]; ok || s["region"] != "eu-west-1" || s["sessionToken"] != "token" || s["addressing"] != "path" {
		t.Fatalf("AWS connect input = %v", s)
	}
	if _, err := runBackups(t, fake, "connect", "--region", "auto", "--bucket", "b"); err == nil || !strings.Contains(err.Error(), "--endpoint is required for Cloudflare R2") {
		t.Fatalf("R2 without --endpoint: %v", err)
	}
	out, err = runBackups(t, fake, "disconnect")
	if err != nil || out != "Disconnected. Backups already in the bucket stay there.\n" {
		t.Fatalf("disconnect = %q, %v", out, err)
	}
}
