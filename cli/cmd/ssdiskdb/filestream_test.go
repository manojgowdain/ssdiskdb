package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/status"
)

// streamEngine answers StreamFileOut and StreamFileIn like the engine does,
// over a real gRPC connection, with small chunks so files span several messages.
type streamEngine struct {
	pb.UnimplementedSSDiskDBAdminServer
	out      []byte // what StreamFileOut sends
	failOut  bool   // end StreamFileOut with an error halfway
	received []byte
	first    *pb.StreamFileUpload
}

func (s *streamEngine) StreamFileOut(r *pb.StreamFileRequest, stream grpc.ServerStreamingServer[pb.StreamFileChunk]) error {
	if r.GetOperation() != "backup" && r.GetOperation() != "export" {
		return status.Error(codes.InvalidArgument, "operation must be backup or export")
	}
	for i := 0; i < len(s.out); i += 3 {
		if s.failOut && i > 0 {
			return status.Error(codes.Internal, "disk full")
		}
		if err := stream.Send(&pb.StreamFileChunk{Data: s.out[i:min(i+3, len(s.out))]}); err != nil {
			return err
		}
	}
	report, _ := json.Marshal(map[string]any{"operation": r.GetOperation(), "options": r.GetOptionsJson(), "records": 7, "bytes": len(s.out)})
	return stream.Send(&pb.StreamFileChunk{ReportJson: string(report)})
}

func (s *streamEngine) StreamFileIn(stream grpc.ClientStreamingServer[pb.StreamFileUpload, pb.JsonReport]) error {
	for {
		msg, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		if s.first == nil {
			s.first = msg
		}
		s.received = append(s.received, msg.GetData()...)
	}
	if s.first.GetOperation() != "verify" && !s.first.GetConfirmed() {
		return status.Error(codes.InvalidArgument, "needs confirmation")
	}
	report, _ := json.Marshal(map[string]any{"ok": true, "restored": 3, "imported": 3, "records": 3, "mode": "replace", "skippedExpired": 0, "contentVerified": true, "createdAt": "now"})
	return stream.SendAndClose(&pb.JsonReport{Json: string(report)})
}

func (s *streamEngine) VerifyBackupFile(_ context.Context, r *pb.FileOperationRequest) (*pb.JsonReport, error) {
	return nil, status.Error(codes.NotFound, filepath.Base(r.GetPath())+": not found on the engine")
}

func runStreaming(t *testing.T, srv *streamEngine, args ...string) (string, error) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	pb.RegisterSSDiskDBAdminServer(server, srv)
	go func() { _ = server.Serve(listener) }()
	defer server.Stop()
	conn, err := grpc.NewClient(listener.Addr().String(), grpc.WithTransportCredentials(insecure.NewCredentials()))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	oldOpen, oldArgs, oldCheck := openFiles, os.Args, engineWroteVisibly
	openFiles = func(engine.Target) (filesAPI, func() error, error) {
		return pb.NewSSDiskDBAdminClient(conn), func() error { return nil }, nil
	}
	// The streaming path never asks whether the engine's file is visible here.
	engineWroteVisibly = func(string) error { t.Fatal("visibility check used with streaming"); return nil }
	os.Args = append([]string{"ssdiskdb"}, args...)
	defer func() { openFiles, os.Args, engineWroteVisibly = oldOpen, oldArgs, oldCheck }()
	var out bytes.Buffer
	err = run(&out)
	return out.String(), err
}

func TestStreamingBackupAndExportWriteHere(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "b.ssdbak")
	srv := &streamEngine{out: []byte("backup bytes, ten+ chunks")}
	out, err := runStreaming(t, srv, "backup", file)
	if err != nil {
		t.Fatal(err)
	}
	if want := "Backup written: " + file + " (7 records, 25 bytes)\n"; out != want {
		t.Fatalf("backup output = %q, want %q", out, want)
	}
	if got, _ := os.ReadFile(file); string(got) != "backup bytes, ten+ chunks" {
		t.Fatalf("file = %q", got)
	}
	export := filepath.Join(dir, "all.jsonl")
	srv.out = []byte("{\"k\":\"a\"}\n")
	if out, err = runStreaming(t, srv, "export", export, "--json"); err != nil {
		t.Fatal(err)
	}
	var report map[string]any
	if err := json.Unmarshal([]byte(out), &report); err != nil || report["path"] != export || report["operation"] != "export" {
		t.Fatalf("export --json = %q (%v)", out, err)
	}
	if got, _ := os.ReadFile(export); string(got) != "{\"k\":\"a\"}\n" {
		t.Fatalf("export file = %q", got)
	}
}

func TestStreamingFailureLeavesNoFile(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "b.ssdbak")
	_, err := runStreaming(t, &streamEngine{out: []byte("0123456789"), failOut: true}, "backup", file)
	if err == nil || !strings.Contains(err.Error(), "disk full") {
		t.Fatalf("err = %v", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left behind: %v", entries)
	}
}

func TestStreamingRestoreVerifyImportSendTheFile(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "in.ssdbak")
	content := bytes.Repeat([]byte("0123456789"), 20_000) // 200 KB: several 64 KiB messages
	if err := os.WriteFile(file, content, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		args      []string
		operation string
		want      string
	}{
		{[]string{"restore", file, "--yes"}, "restore", "Restored 3 records from " + file + " (replace; 0 already expired).\n"},
		{[]string{"verify", file}, "verify", "OK: 3 records, created now, content verified\n"},
		{[]string{"import", file, "--yes"}, "import", "Imported 3 records from " + file + " (0 already expired).\n"},
	} {
		srv := &streamEngine{}
		out, err := runStreaming(t, srv, c.args...)
		if err != nil || out != c.want {
			t.Fatalf("%s = %q, %v; want %q", c.operation, out, err, c.want)
		}
		if srv.first.GetOperation() != c.operation || !bytes.Equal(srv.received, content) {
			t.Fatalf("%s: operation %q, %d of %d bytes", c.operation, srv.first.GetOperation(), len(srv.received), len(content))
		}
	}
	// A file that is not here: the engine is asked with the path and answers from its side.
	if _, err := runStreaming(t, &streamEngine{}, "verify", filepath.Join(dir, "missing.ssdbak")); err == nil || !strings.Contains(err.Error(), "missing.ssdbak: not found on the engine") {
		t.Fatalf("missing file: %v", err)
	}
}
