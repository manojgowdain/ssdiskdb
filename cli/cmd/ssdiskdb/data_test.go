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
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeData struct {
	calls []*pb.CallUnscopedRequest
	reply string
	err   error
}

func (f *fakeData) Catalog(context.Context, *pb.Empty, ...grpc.CallOption) (*pb.CatalogResponse, error) {
	return &pb.CatalogResponse{Operations: []*pb.Operation{
		{Name: "get", Category: "Strings and keys", ReadOnly: true, ExampleArgsJson: `["key"]`},
		{Name: "set", Category: "Strings and keys"},
		{Name: "del", Category: "Strings and keys", RequiresConfirmation: true},
		{Name: "compact", Category: "Maintenance", Maintenance: true},
	}}, nil
}

func (f *fakeData) CallUnscoped(_ context.Context, in *pb.CallUnscopedRequest, _ ...grpc.CallOption) (*pb.CallResult, error) {
	f.calls = append(f.calls, in)
	return &pb.CallResult{ResultJson: f.reply}, f.err
}

// runWith runs the CLI with args against fake, returning output and error.
func runWith(t *testing.T, fake *fakeData, args ...string) (string, error) {
	t.Helper()
	oldOpen, oldArgs := openData, os.Args
	openData = func(engine.Target) (dataAPI, func() error, error) { return fake, func() error { return nil }, nil }
	os.Args = append([]string{"ssdiskdb"}, args...)
	defer func() { openData, os.Args = oldOpen, oldArgs }()
	var out bytes.Buffer
	err := run(&out)
	return out.String(), err
}

func TestDbMethodsListsDataOperations(t *testing.T) {
	out, err := runWith(t, &fakeData{}, "db", "methods")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out, "Strings and keys       get [read]\n") || !strings.Contains(out, "del [write] (requires --yes)") {
		t.Fatalf("methods output = %q", out)
	}
	if strings.Contains(out, "compact") {
		t.Fatalf("maintenance operation listed: %q", out)
	}
}

func TestDbMethodsJSON(t *testing.T) {
	out, err := runWith(t, &fakeData{}, "db", "methods", "--json")
	if err != nil {
		t.Fatal(err)
	}
	var ops []map[string]any
	if err := json.Unmarshal([]byte(out), &ops); err != nil {
		t.Fatalf("not JSON: %v\n%s", err, out)
	}
	if len(ops) != 3 || ops[0]["name"] != "get" || ops[0]["readOnly"] != true || ops[2]["requiresConfirmation"] != true {
		t.Fatalf("ops = %v", ops)
	}
}

func TestDbCallPrintsIndentedResult(t *testing.T) {
	fake := &fakeData{reply: `{"n":1}`}
	out, err := runWith(t, fake, "db", "call", "get", `["k"]`)
	if err != nil {
		t.Fatal(err)
	}
	if out != "{\n  \"n\": 1\n}\n" {
		t.Fatalf("output = %q", out)
	}
	if len(fake.calls) != 1 || fake.calls[0].Method != "get" || fake.calls[0].ArgsJson != `["k"]` || fake.calls[0].Confirmed {
		t.Fatalf("calls = %v", fake.calls)
	}
}

func TestDbCallRefusals(t *testing.T) {
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"db", "call", "set", "not-json"}, "valid JSON"},
		{[]string{"db", "call", "set", `{"a":1}`}, "JSON array"},
		{[]string{"db", "call", "gett", "[]"}, "unknown data method"},
		{[]string{"db", "call", "compact", "[]"}, "unknown data method"},
		{[]string{"db", "call", "del", `["k"]`}, "--yes"},
		{[]string{"db", "call", "get"}, "usage"},
	} {
		fake := &fakeData{}
		_, err := runWith(t, fake, tc.args...)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%v: err = %v, want %q", tc.args, err, tc.want)
		}
		if len(fake.calls) != 0 {
			t.Errorf("%v: engine was called", tc.args)
		}
	}
}

func TestDbCallYesConfirms(t *testing.T) {
	fake := &fakeData{reply: "1"}
	if _, err := runWith(t, fake, "db", "call", "del", `["k"]`, "--yes"); err != nil {
		t.Fatal(err)
	}
	if len(fake.calls) != 1 || !fake.calls[0].Confirmed {
		t.Fatalf("calls = %v", fake.calls)
	}
}

func TestDbCallShowsEngineMessage(t *testing.T) {
	fake := &fakeData{err: status.Error(codes.InvalidArgument, "WRONGTYPE Operation against a key holding the wrong kind of value")}
	_, err := runWith(t, fake, "db", "call", "get", `["k"]`)
	if err == nil || err.Error() != "WRONGTYPE Operation against a key holding the wrong kind of value" {
		t.Fatalf("err = %v", err)
	}
}

func TestTTLCommands(t *testing.T) {
	fake := &fakeData{reply: "59998"}
	out, err := runWith(t, fake, "ttl", "k")
	if err != nil || out != "59998\n" {
		t.Fatalf("ttl: out=%q err=%v", out, err)
	}
	fake = &fakeData{reply: "true"}
	if out, err = runWith(t, fake, "expire", "k", "60000"); err != nil || out != "true\n" {
		t.Fatalf("expire: out=%q err=%v", out, err)
	}
	if fake.calls[0].Method != "expire" || fake.calls[0].ArgsJson != `["k",60000]` {
		t.Fatalf("expire call = %v", fake.calls[0])
	}
	fake = &fakeData{reply: "true"}
	if _, err = runWith(t, fake, "persist", "k"); err != nil || fake.calls[0].ArgsJson != `["k"]` {
		t.Fatalf("persist: err=%v calls=%v", err, fake.calls)
	}
}

func TestTTLRefusals(t *testing.T) {
	for _, args := range [][]string{{"expire", "k", "-5"}, {"expire", "k", "1.5"}, {"expire", "k"}, {"ttl"}, {"persist", "a", "b"}} {
		fake := &fakeData{}
		if _, err := runWith(t, fake, args...); err == nil {
			t.Errorf("%v: no error", args)
		}
		if len(fake.calls) != 0 {
			t.Errorf("%v: engine was called", args)
		}
	}
}
