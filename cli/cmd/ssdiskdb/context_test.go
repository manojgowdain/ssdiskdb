package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/cli/internal/contexts"
)

// No test may see, or be sent to, the servers saved on this computer.
func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "ssdb-cli-")
	if err != nil {
		panic(err)
	}
	_ = os.Setenv("SSDISKDB_CONTEXTS_FILE", filepath.Join(dir, "contexts.json"))
	_ = os.Unsetenv("SSDISKDB_CONTEXT")
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

// remote records what would run elsewhere, with these contexts saved.
func remote(t *testing.T, current string) *[][]string {
	t.Helper()
	t.Setenv("SSDISKDB_CONTEXTS_FILE", filepath.Join(t.TempDir(), "contexts.json"))
	store := contexts.Store{Current: current, Contexts: map[string]contexts.Context{
		"prod": {SSH: "deploy@db1"}, "box": {Docker: "ssdiskdb"}, "shop": {URL: "ssdiskdb://key@127.0.0.1:1/shop"},
	}}
	if err := store.Save(); err != nil {
		t.Fatal(err)
	}
	var ran [][]string
	old := runRemote
	runRemote = func(command []string) error { ran = append(ran, command); return exitCode(3) }
	t.Cleanup(func() { runRemote, active = old, contexts.Context{} })
	return &ran
}

func TestCommandsGoToTheChosenContext(t *testing.T) {
	ran := remote(t, "prod")
	fake := &fakeData{reply: `"v"`}
	for _, c := range []struct {
		args []string
		want []string // nil: runs here
	}{
		{[]string{"server", "add", "my-app"}, []string{"ssh", "-T", "--", "deploy@db1", "ssdiskdb server add my-app"}},
		{[]string{"--context", "box", "get", "a b"}, []string{"docker", "exec", "-i", "-u", "ssdiskdb", "ssdiskdb", "ssdiskdb", "get", "a b"}},
		{[]string{"get", "k", "--context=box"}, []string{"docker", "exec", "-i", "-u", "ssdiskdb", "ssdiskdb", "ssdiskdb", "get", "k"}},
		{[]string{"--context", "local", "get", "k"}, nil},
		{[]string{"get", "k", "--path", "somewhere"}, nil},
		{[]string{"version"}, nil},
	} {
		*ran, fake.calls = nil, nil
		_, err := runWith(t, fake, c.args...)
		if c.want == nil {
			if err != nil || len(*ran) != 0 {
				t.Errorf("%q: %v, ran %q", c.args, err, *ran)
			}
			continue
		}
		var exit exitCode
		if !errors.As(err, &exit) || exit != 3 || len(*ran) != 1 || !reflect.DeepEqual((*ran)[0], c.want) || len(fake.calls) != 0 {
			t.Errorf("%q: %v\n ran %q\nwant %q", c.args, err, *ran, c.want)
		}
	}
	t.Setenv("SSDISKDB_CONTEXT", "box")
	*ran = nil
	if _, _ = runWith(t, fake, "info"); len(*ran) != 1 || (*ran)[0][0] != "docker" {
		t.Errorf("SSDISKDB_CONTEXT: ran %q", *ran)
	}
}

func TestRefusedBeforeConnecting(t *testing.T) {
	ran := remote(t, "prod")
	for _, c := range []struct{ args, want string }{
		{"backup here.ssdb", "log in to the server"},
		{"backups connect --bucket b", "log in to the server"},
		{"backups create --encrypt --passphrase-file p", "--passphrase-file names a file of this computer"},
		{"get", "accepts 1 arg"},
		{"--context nowhere get k", "no context"},
		{"--context shop server list", "has only an API key"},
	} {
		if _, err := runWith(t, &fakeData{}, strings.Fields(c.args)...); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: %v", c.args, err)
		}
	}
	if len(*ran) != 0 {
		t.Errorf("ran %q", *ran)
	}
}

func TestContextCommands(t *testing.T) {
	t.Setenv("SSDISKDB_CONTEXTS_FILE", filepath.Join(t.TempDir(), "contexts.json"))
	step := func(want string, args ...string) {
		t.Helper()
		out, err := runWith(t, &fakeData{}, args...)
		if err != nil {
			out += err.Error()
		}
		if !strings.Contains(out, want) || strings.Contains(out, "secret") {
			t.Errorf("%q = %q, want %q", args, out, want)
		}
	}
	step("used from now on", "context", "add", "shop", "ssdiskdb://secret@db.example.com/shop")
	step("context use prod", "context", "add", "prod", "--ssh", "me@db1", "--sudo")
	step("* shop", "context", "list")
	step("Commands now go to prod (ssh me@db1, sudo)", "context", "use", "prod")
	step("Commands now go to local", "context", "use", "local")
	step("* local", "context", "list")
	step("Removed prod", "context", "remove", "prod")
	step("no context", "context", "use", "prod")
	step("either a connection address", "context", "add", "x", "ssdiskdb://secret@h/s", "--ssh", "h")
}

func TestKeyCommands(t *testing.T) {
	for _, c := range []struct{ args, reply, method, sent, out, fails string }{
		{"get k", `"text"`, "get", `["k"]`, "text\n", ""},
		{"get k", `{"a":1}`, "get", `["k"]`, "{\n  \"a\": 1\n}\n", ""},
		{"get k", `{"$ssdb":"undefined"}`, "get", `["k"]`, "", "there is no key"},
		{"set k 5", `1`, "set", `["k","5"]`, "OK\n", ""},
		{"set k 5 --json --ttl 10m", `1`, "set", `["k",5,{"ttl":600000}]`, "OK\n", ""},
		{"set k {a --json", ``, "", "", "", "not valid JSON"},
		{"set k v --ttl 0s", ``, "", "", "", "at least 1ms"},
		{"del a b --yes", `2`, "mdelete", `[["a","b"]]`, "2\n", ""},
		{"del a", ``, "", "", "", "add --yes"},
	} {
		fake := &fakeData{reply: c.reply}
		out, err := runWith(t, fake, strings.Fields(c.args)...)
		if (err != nil) != (c.fails != "") || (err != nil && !strings.Contains(err.Error(), c.fails)) || out != c.out {
			t.Errorf("%s = %q, %v", c.args, out, err)
		}
		if c.method != "" && (len(fake.calls) != 1 || fake.calls[0].GetMethod() != c.method || fake.calls[0].GetArgsJson() != c.sent) {
			t.Errorf("%s sent %v", c.args, fake.calls)
		}
	}
}

// An API key cannot read the engine's catalog, so the CLI has its own list.
func TestConfirmedMethodsMatchTheEngine(t *testing.T) {
	raw, err := os.ReadFile("../../../engine/crates/ssdb-server/catalog.json")
	if err != nil {
		t.Skip("not in the repository: ", err)
	}
	var catalog struct {
		Data []struct {
			Name                 string `json:"name"`
			RequiresConfirmation bool   `json:"requiresConfirmation"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil {
		t.Fatal(err)
	}
	var want []string
	for _, op := range catalog.Data {
		if op.RequiresConfirmation {
			want = append(want, op.Name)
		}
	}
	if !slices.Equal(want, confirmed) {
		t.Errorf("engine %q\n   cli %q", want, confirmed)
	}
}
