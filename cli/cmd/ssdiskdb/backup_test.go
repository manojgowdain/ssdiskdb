package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// The fake engines here write no files; TestEngineWroteVisibly covers the check.
func init() { engineWroteVisibly = func(string) error { return nil } }

func TestEngineWroteVisibly(t *testing.T) {
	check := visibleCheck
	dir := t.TempDir()
	if err := check(filepath.Join(dir, "missing.ssdb")); err == nil || !strings.Contains(err.Error(), "not visible here") {
		t.Fatalf("missing file: %v", err)
	}
	present := filepath.Join(dir, "b.ssdb")
	if err := os.WriteFile(present, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := check(present); err != nil {
		t.Fatal(err)
	}
}

type fakeFiles struct {
	calls   map[string][]*pb.FileOperationRequest
	replies map[string]string
	pages   []*pb.KeysPageRequest
	page    *pb.KeysPageResponse
	err     error
}

func (f *fakeFiles) record(name string, in *pb.FileOperationRequest) (*pb.JsonReport, error) {
	if f.calls == nil {
		f.calls = map[string][]*pb.FileOperationRequest{}
	}
	f.calls[name] = append(f.calls[name], in)
	return &pb.JsonReport{Json: f.replies[name]}, f.err
}
func (f *fakeFiles) BackupToFile(_ context.Context, in *pb.FileOperationRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	return f.record("backup", in)
}
func (f *fakeFiles) RestoreFromFile(_ context.Context, in *pb.FileOperationRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	return f.record("restore", in)
}
func (f *fakeFiles) VerifyBackupFile(_ context.Context, in *pb.FileOperationRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	return f.record("verify", in)
}
func (f *fakeFiles) ExportData(_ context.Context, in *pb.FileOperationRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	return f.record("export", in)
}
func (f *fakeFiles) ImportData(_ context.Context, in *pb.FileOperationRequest, _ ...grpc.CallOption) (*pb.JsonReport, error) {
	return f.record("import", in)
}
func (f *fakeFiles) KeysPage(_ context.Context, in *pb.KeysPageRequest, _ ...grpc.CallOption) (*pb.KeysPageResponse, error) {
	f.pages = append(f.pages, in)
	return f.page, f.err
}

// fakeFiles is an engine from before the streaming calls: the commands fall back to paths.
func (f *fakeFiles) StreamFileOut(context.Context, *pb.StreamFileRequest, ...grpc.CallOption) (grpc.ServerStreamingClient[pb.StreamFileChunk], error) {
	return nil, status.Error(codes.Unimplemented, "unknown method StreamFileOut")
}
func (f *fakeFiles) StreamFileIn(context.Context, ...grpc.CallOption) (grpc.ClientStreamingClient[pb.StreamFileUpload, pb.JsonReport], error) {
	return nil, status.Error(codes.Unimplemented, "unknown method StreamFileIn")
}

func runFiles(t *testing.T, fake *fakeFiles, args ...string) (string, error) {
	t.Helper()
	oldOpen, oldArgs := openFiles, os.Args
	openFiles = func(engine.Target) (filesAPI, func() error, error) { return fake, func() error { return nil }, nil }
	os.Args = append([]string{"ssdiskdb"}, args...)
	defer func() { openFiles, os.Args = oldOpen, oldArgs }()
	var out bytes.Buffer
	err := run(&out)
	return out.String(), err
}

func options(t *testing.T, in *pb.FileOperationRequest) map[string]any {
	t.Helper()
	var o map[string]any
	if in.GetOptionsJson() != "" {
		if err := json.Unmarshal([]byte(in.GetOptionsJson()), &o); err != nil {
			t.Fatalf("options %q: %v", in.GetOptionsJson(), err)
		}
	}
	return o
}

func TestBackupSendsAbsolutePathAndOptions(t *testing.T) {
	t.Setenv("SSDISKDB_BACKUP_PASSPHRASE", "a long passphrase")
	fake := &fakeFiles{replies: map[string]string{"backup": `{"path":"/x/b.ssdbak","records":2,"bytes":300,"encrypted":true,"compressed":true}`}}
	out, err := runFiles(t, fake, "backup", "b.ssdbak", "--encrypt")
	if err != nil {
		t.Fatal(err)
	}
	if out != "Backup written: /x/b.ssdbak (2 records, 300 bytes, encrypted, gzip)\n" {
		t.Fatalf("backup output = %q", out)
	}
	in := fake.calls["backup"][0]
	if !filepath.IsAbs(in.GetPath()) || filepath.Base(in.GetPath()) != "b.ssdbak" {
		t.Fatalf("path = %q", in.GetPath())
	}
	if o := options(t, in); o["compress"] != true || o["passphrase"] != "a long passphrase" {
		t.Fatalf("options = %v", o)
	}
	if _, err := runFiles(t, fake, "backup", "c.ssdbak", "--no-compress", "--json"); err != nil {
		t.Fatal(err)
	}
	if o := options(t, fake.calls["backup"][1]); o["compress"] != false || o["passphrase"] != nil {
		t.Fatalf("plain backup options = %v", o)
	}
}

func TestBackupEncryptNeedsPassphrase(t *testing.T) {
	t.Setenv("SSDISKDB_BACKUP_PASSPHRASE", "")
	fake := &fakeFiles{}
	_, err := runFiles(t, fake, "backup", "b.ssdbak", "--encrypt")
	if err == nil || !strings.Contains(err.Error(), "--encrypt needs a passphrase") || len(fake.calls["backup"]) != 0 {
		t.Fatalf("err = %v, calls %v", err, fake.calls)
	}
	file := filepath.Join(t.TempDir(), "pass.txt")
	if err := os.WriteFile(file, []byte("from a file\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	fake.replies = map[string]string{"backup": `{"path":"b","records":0,"bytes":1}`}
	if _, err := runFiles(t, fake, "backup", "b.ssdbak", "--encrypt", "--passphrase-file", file); err != nil {
		t.Fatal(err)
	}
	if o := options(t, fake.calls["backup"][0]); o["passphrase"] != "from a file" {
		t.Fatalf("options = %v", o)
	}
}

func TestRestoreNeedsYesAndConfirms(t *testing.T) {
	t.Setenv("SSDISKDB_BACKUP_PASSPHRASE", "")
	fake := &fakeFiles{replies: map[string]string{"restore": `{"path":"/x/b.ssdbak","mode":"merge","restored":2,"skippedExpired":0}`}}
	_, err := runFiles(t, fake, "restore", "b.ssdbak")
	if err == nil || !strings.Contains(err.Error(), "--yes") || len(fake.calls["restore"]) != 0 {
		t.Fatalf("restore without --yes: %v", err)
	}
	out, err := runFiles(t, fake, "restore", "b.ssdbak", "--yes", "--merge")
	if err != nil {
		t.Fatal(err)
	}
	if out != "Restored 2 records from /x/b.ssdbak (merge; 0 already expired).\n" {
		t.Fatalf("restore output = %q", out)
	}
	in := fake.calls["restore"][0]
	if !in.GetConfirmed() || options(t, in)["mode"] != "merge" {
		t.Fatalf("restore request = %v", in)
	}
}

func TestRestoreFallsBackToOfflineWhenEngineIsDown(t *testing.T) {
	exe, argsFile := fakeServer(t, 0)
	data := t.TempDir()
	fake := &fakeFiles{err: status.Error(codes.Unavailable, "connection refused")}
	out, err := runFiles(t, fake, "restore", "b.ssdbak", "--yes", "--path", data, "--server", exe)
	if err != nil {
		t.Fatal(err)
	}
	args, _ := os.ReadFile(argsFile)
	got := strings.TrimSpace(string(args))
	if !strings.HasPrefix(got, "restore --path "+data+" ") || !strings.HasSuffix(got, "b.ssdbak --mode replace") {
		t.Fatalf("server args = %q", got)
	}
	if !strings.Contains(out, "(engine stopped: restored offline)") {
		t.Fatalf("offline restore output = %q", out)
	}
	// Without --path there is no folder to restore offline.
	if _, err := runFiles(t, fake, "restore", "b.ssdbak", "--yes"); err == nil || !strings.Contains(err.Error(), "is the engine running") {
		t.Fatalf("restore without engine or --path: %v", err)
	}
}

func TestVerifyReportsAndExitCode(t *testing.T) {
	fake := &fakeFiles{replies: map[string]string{"verify": `{"ok":true,"records":2,"createdAt":"2026-12-22T10:00:00Z","contentVerified":true}`}}
	out, err := runFiles(t, fake, "verify", "b.ssdbak")
	if err != nil || out != "OK: 2 records, created 2026-12-22T10:00:00Z, content verified\n" {
		t.Fatalf("verify = %q, %v", out, err)
	}
	fake.replies["verify"] = `{"ok":true,"records":2,"createdAt":"2026-12-22T10:00:00Z","contentVerified":false,"encrypted":true}`
	out, _ = runFiles(t, fake, "verify", "b.ssdbak")
	if !strings.Contains(out, "(checksum only; set SSDISKDB_BACKUP_PASSPHRASE to verify encrypted content)") {
		t.Fatalf("checksum-only verify = %q", out)
	}
	fake.replies["verify"] = `{"ok":false,"error":"checksum mismatch"}`
	out, err = runFiles(t, fake, "verify", "b.ssdbak")
	var exit exitCode
	if !errors.As(err, &exit) || out != "FAILED: checksum mismatch\n" {
		t.Fatalf("failed verify = %q, %v", out, err)
	}
}

func TestExportAndImport(t *testing.T) {
	fake := &fakeFiles{replies: map[string]string{
		"export": `{"path":"/x/out.jsonl","records":2}`,
		"import": `{"path":"/x/out.jsonl","imported":2,"skippedExpired":1}`,
	}}
	out, err := runFiles(t, fake, "export", "out.jsonl")
	if err != nil || out != "Exported 2 records to /x/out.jsonl\n" {
		t.Fatalf("export = %q, %v", out, err)
	}
	if _, err := runFiles(t, fake, "import", "out.jsonl"); err == nil || !strings.Contains(err.Error(), "--yes") {
		t.Fatalf("import without --yes: %v", err)
	}
	out, err = runFiles(t, fake, "import", "out.jsonl", "--yes", "--replace")
	if err != nil || out != "Imported 2 records from /x/out.jsonl (1 already expired).\n" {
		t.Fatalf("import = %q, %v", out, err)
	}
	in := fake.calls["import"][0]
	if !in.GetConfirmed() || options(t, in)["mode"] != "replace" {
		t.Fatalf("import request = %v", in)
	}
	if _, err := runFiles(t, fake, "export"); err == nil || !strings.Contains(err.Error(), "Usage: ssdiskdb export <file.jsonl>") {
		t.Fatalf("export without a file: %v", err)
	}
}

func TestScan(t *testing.T) {
	fake := &fakeFiles{page: &pb.KeysPageResponse{Entries: []*pb.KeyEntry{
		{Key: "s:a", ValueJson: "1"},
		{Key: "z:z", ValueJson: `[{"member":"m","score":2}]`},
	}, Cursor: "next-1"}}
	out, err := runFiles(t, fake, "scan", "a", "--limit", "2", "--type", "string")
	if err != nil {
		t.Fatal(err)
	}
	if out != "s:a\t1\nz:z\t[{\"member\":\"m\",\"score\":2}]\n-- more: --cursor 'next-1'\n" {
		t.Fatalf("scan output = %q", out)
	}
	if p := fake.pages[0]; p.GetLimit() != 2 || p.GetSearch() != "a" || p.GetType() != "string" || p.GetCursor() != "" {
		t.Fatalf("page request = %v", p)
	}
	fake.page = &pb.KeysPageResponse{LastPage: true}
	out, err = runFiles(t, fake, "scan", "--cursor", "next-1", "--json")
	if err != nil || out != "{\n  \"cursor\": null,\n  \"entries\": []\n}\n" || fake.pages[1].GetCursor() != "next-1" || fake.pages[1].GetLimit() != 100 {
		t.Fatalf("scan --json = %q, %v, %v", out, err, fake.pages[1])
	}
}
