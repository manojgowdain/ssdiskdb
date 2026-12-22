package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeMaint struct {
	info, usage, check string
	countKeys          []bool
	usageOptions       []string
	repairs            []bool
	compacts           int
	readOnly           []*pb.SetReadOnlyRequest
	err                error
}

func (f *fakeMaint) Info(_ context.Context, in *pb.InfoRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	f.countKeys = append(f.countKeys, in.GetCountKeys())
	return &pb.JsonReport{Json: f.info}, f.err
}
func (f *fakeMaint) Usage(_ context.Context, in *pb.UsageRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	f.usageOptions = append(f.usageOptions, in.GetOptionsJson())
	return &pb.JsonReport{Json: f.usage}, f.err
}
func (f *fakeMaint) CheckIntegrity(_ context.Context, in *pb.CheckIntegrityRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	f.repairs = append(f.repairs, in.GetRepair())
	return &pb.JsonReport{Json: f.check}, f.err
}
func (f *fakeMaint) Compact(context.Context, *pb.Empty, ...grpc.CallOption) (*pb.Empty, error) {
	f.compacts++
	return &pb.Empty{}, f.err
}
func (f *fakeMaint) SetReadOnly(_ context.Context, in *pb.SetReadOnlyRequest, _ ...grpc.CallOption) (*pb.Empty, error) {
	f.readOnly = append(f.readOnly, in)
	return &pb.Empty{}, f.err
}

func runMaint(t *testing.T, fake *fakeMaint, args ...string) (string, error) {
	t.Helper()
	oldOpen, oldArgs := openMaint, os.Args
	openMaint = func(engine.Target) (maintAPI, func() error, error) { return fake, func() error { return nil }, nil }
	os.Args = append([]string{"ssdiskdb"}, args...)
	defer func() { openMaint, os.Args = oldOpen, oldArgs }()
	var out bytes.Buffer
	err := run(&out)
	return out.String(), err
}

func TestInfoPrintsReportAndCountsKeysOnRequest(t *testing.T) {
	fake := &fakeMaint{info: `{"keys":2,"readOnly":false}`}
	out, err := runMaint(t, fake, "info", "--count-keys")
	if err != nil {
		t.Fatal(err)
	}
	if out != "{\n  \"keys\": 2,\n  \"readOnly\": false\n}\n" {
		t.Fatalf("info output = %q", out)
	}
	if _, err := runMaint(t, fake, "info"); err != nil {
		t.Fatal(err)
	}
	if len(fake.countKeys) != 2 || !fake.countKeys[0] || fake.countKeys[1] {
		t.Fatalf("countKeys = %v", fake.countKeys)
	}
}

const sampleUsage = `{"exact":true,"keys":2,"records":3,"logicalBytes":2048,"indexBytes":10,
"types":{"string":{"keys":1,"bytes":1024},"zset":{"keys":1,"bytes":1024}},"namespaces":{"Local":{"keys":2,"bytes":2048}},
"largest":[{"key":"a","namespace":"Local","type":"string","bytes":1024},{"key":"z","namespace":"app","type":"zset","bytes":1024}],
"expiry":{"withinHour":1,"withinDay":0,"withinWeek":0,"later":0,"never":2},
"disk":{"totalBytes":5242880,"dataBytes":4194304,"logBytes":1048576,"configBytes":0,"otherBytes":0}}`

func TestUsageText(t *testing.T) {
	fake := &fakeMaint{usage: sampleUsage}
	out, err := runMaint(t, fake, "usage", "--top", "5", "--path", "/data")
	if err != nil {
		t.Fatal(err)
	}
	if fake.usageOptions[0] != `{"top":5}` {
		t.Fatalf("options = %q", fake.usageOptions[0])
	}
	// The exact text of the 0.5 formatUsage (legacy/node-0.x/cli/usage.ts) for this report.
	const want = "Storage used by /data\n\n  On disk                        5.0 MB\n    data files                   4.0 MB\n    write-ahead log              1.0 MB\n    accounts and settings           0 B\n    other                           0 B\n  Keys and values, uncompressed  2.0 KB\n  Indexes, uncompressed            10 B\n\nBy type\n  type    keys    size  share\n  string     1  1.0 KB    50%\n  zset       1  1.0 KB    50%\n\nLargest keys\n  key        type    size\n  a        string  1.0 KB\n  app / z    zset  1.0 KB\n\nRecords by time left\n  under 1 hour   1\n  1 to 24 hours  0\n  1 to 7 days    0\n  over 7 days    0\n  never expires  2\n"
	if out != want {
		t.Fatalf("usage output:\n%s\nwant:\n%s", out, want)
	}
	if strings.Contains(out, "By namespace") {
		t.Fatalf("one namespace should not get a table:\n%s", out)
	}
	jsonOut, err := runMaint(t, fake, "usage", "--json")
	if err != nil || !strings.HasPrefix(jsonOut, "{\n  \"exact\": true,") || fake.usageOptions[1] != `{"top":10}` {
		t.Fatalf("usage --json = %q, %v, options %q", jsonOut, err, fake.usageOptions[1])
	}
}

func TestUsageEmptyAndLowerBound(t *testing.T) {
	fake := &fakeMaint{usage: `{"exact":false,"keys":0,"records":100,"logicalBytes":0,"indexBytes":0,"types":{},"namespaces":{},"largest":[],
"expiry":{"withinHour":0,"withinDay":0,"withinWeek":0,"later":0,"never":0},"disk":{"totalBytes":0,"dataBytes":0,"logBytes":0,"configBytes":0,"otherBytes":0}}`}
	out, err := runMaint(t, fake, "usage")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "Counting stopped after 100 records") || !strings.HasSuffix(out, "No keys yet.\n") {
		t.Fatalf("usage output = %q", out)
	}
}

func TestCheckExitCodeFollowsReport(t *testing.T) {
	fake := &fakeMaint{check: `{"ok":true,"problems":[]}`}
	out, err := runMaint(t, fake, "check")
	if err != nil || !strings.Contains(out, "\"ok\": true") {
		t.Fatalf("check = %q, %v", out, err)
	}
	fake.check = `{"ok":false,"problems":["index"]}`
	out, err = runMaint(t, fake, "check", "--repair")
	var exit exitCode
	if !errors.As(err, &exit) || exit != 1 || !strings.Contains(out, "\"ok\": false") {
		t.Fatalf("failed check = %q, %v", out, err)
	}
	if len(fake.repairs) != 2 || fake.repairs[0] || !fake.repairs[1] {
		t.Fatalf("repairs = %v", fake.repairs)
	}
}

func TestCompactAndReadonly(t *testing.T) {
	fake := &fakeMaint{}
	out, err := runMaint(t, fake, "compact")
	if err != nil || out != "Compaction finished.\n" || fake.compacts != 1 {
		t.Fatalf("compact = %q, %v", out, err)
	}
	out, err = runMaint(t, fake, "compact", "--json")
	if err != nil || out != "{\n  \"compacted\": true\n}\n" {
		t.Fatalf("compact --json = %q, %v", out, err)
	}
	out, err = runMaint(t, fake, "readonly", "on", "--reason", "migration")
	if err != nil || out != "Read-only mode on.\n" {
		t.Fatalf("readonly on = %q, %v", out, err)
	}
	out, err = runMaint(t, fake, "readonly", "off")
	if err != nil || out != "Read-only mode off.\n" {
		t.Fatalf("readonly off = %q, %v", out, err)
	}
	if len(fake.readOnly) != 2 || !fake.readOnly[0].GetReadOnly() || fake.readOnly[0].GetReason() != "migration" || fake.readOnly[1].GetReadOnly() {
		t.Fatalf("readOnly calls = %v", fake.readOnly)
	}
	if _, err := runMaint(t, fake, "readonly", "maybe"); err == nil || !strings.Contains(err.Error(), "Usage: ssdiskdb readonly <on|off>") {
		t.Fatalf("readonly maybe: %v", err)
	}
	if len(fake.readOnly) != 2 {
		t.Fatal("a bad mode reached the engine")
	}
}

func TestMaintenanceShowsEngineMessage(t *testing.T) {
	fake := &fakeMaint{err: status.Error(codes.FailedPrecondition, "READONLY the database is read-only")}
	if _, err := runMaint(t, fake, "compact"); err == nil || err.Error() != "READONLY the database is read-only" {
		t.Fatalf("err = %v", err)
	}
}

// fakeServer writes a script that stands in for ssdiskdb-server and records its arguments.
func fakeServer(t *testing.T, exit int) (exe, argsFile string) {
	t.Helper()
	dir := t.TempDir()
	argsFile = filepath.Join(dir, "args.txt")
	if runtime.GOOS == "windows" {
		exe = filepath.Join(dir, "ssdiskdb-server.cmd")
		script := "@echo off\r\necho %*> \"" + argsFile + "\"\r\n"
		if exit != 0 {
			script += "echo LevelDB repair failed: LOCK held 1>&2\r\nexit /b 1\r\n"
		}
		if err := os.WriteFile(exe, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		return exe, argsFile
	}
	exe = filepath.Join(dir, "ssdiskdb-server")
	script := "#!/bin/sh\necho \"$@\" > '" + argsFile + "'\n"
	if exit != 0 {
		script += "echo 'LevelDB repair failed: LOCK held' >&2\nexit 1\n"
	}
	if err := os.WriteFile(exe, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return exe, argsFile
}

func TestRepairRunsServerOffline(t *testing.T) {
	exe, argsFile := fakeServer(t, 0)
	data := t.TempDir()
	out, err := runMaint(t, &fakeMaint{}, "repair", "--path", data, "--server", exe)
	if err != nil {
		t.Fatal(err)
	}
	args, _ := os.ReadFile(argsFile)
	if got := strings.TrimSpace(string(args)); got != "repair --path "+data {
		t.Fatalf("server args = %q", got)
	}
	want := "LevelDB repair finished for " + data + ". Run 'ssdiskdb check --repair' next to rebuild indexes.\n"
	if out != want {
		t.Fatalf("repair output = %q", out)
	}
}

func TestRepairRefusals(t *testing.T) {
	if _, err := runMaint(t, &fakeMaint{}, "repair"); err == nil || !strings.Contains(err.Error(), "--path") {
		t.Fatalf("repair without --path: %v", err)
	}
	exe, _ := fakeServer(t, 1)
	_, err := runMaint(t, &fakeMaint{}, "repair", "--path", t.TempDir(), "--server", exe)
	if err == nil || !strings.Contains(err.Error(), "repair failed") || !strings.Contains(err.Error(), "stop the server") {
		t.Fatalf("failed repair: %v", err)
	}
}
