package contexts

import (
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func TestStoreKeepsContextsPrivate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "new", "contexts.json")
	t.Setenv("SSDISKDB_CONTEXTS_FILE", path)
	store, err := Load()
	if err != nil || len(store.Contexts) != 0 {
		t.Fatalf("missing file: %v %v", store, err)
	}
	shop := Context{URL: "ssdiskdb://secret-key@db.example.com/shop"}
	if err := store.Add("shop", shop); err != nil {
		t.Fatal(err)
	}
	if err := store.Add("prod", Context{SSH: "deploy@203.0.113.10", Docker: "ssdiskdb"}); err != nil {
		t.Fatal(err)
	}
	if err := store.Save(); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(path); runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %v", info.Mode())
	}
	again, err := Load()
	if err != nil || !reflect.DeepEqual(again, store) || again.Current != "shop" {
		t.Fatalf("loaded %v %v", again, err)
	}
	if text := shop.String(); strings.Contains(text, "secret-key") || !strings.Contains(text, "db.example.com/shop") {
		t.Fatalf("String() = %q", text)
	}
	if err := again.Remove("shop"); err != nil || again.Current != "" {
		t.Fatalf("remove: %v %v", again, err)
	}
	if _, err := again.Get("shop"); err == nil {
		t.Fatal("a removed context was found")
	}
	if c, err := again.Get(Local); err != nil || c.Remote() || c.URL != "" {
		t.Fatalf("local = %v %v", c, err)
	}
}

func TestBadContextsAreRefused(t *testing.T) {
	good := Context{SSH: "db1"}
	for name, c := range map[string]Context{
		"local": good, "-x": good, "a b": good, "": good,
		"none": {}, "both": {URL: "ssdiskdb://k@h/s", SSH: "db1"}, "address": {URL: "http//nope"},
		"option": {SSH: "-oProxyCommand=calc"}, "spaces": {SSH: "db1 rm"}, "container": {Docker: "--privileged"}, "sudo": {Docker: "x", Sudo: true},
	} {
		store := Store{Contexts: map[string]Context{}}
		if store.Add(name, c) == nil {
			t.Errorf("%q %+v was accepted", name, c)
		}
	}
}

func TestSSHAddresses(t *testing.T) {
	for address, ok := range map[string]bool{"db1": true, "me@10.0.0.1": true, "ssh://me@db.example.com:2222": true, "ssh://-oX": false, "a/b": false} {
		if err := (Context{SSH: address}).check(); (err == nil) != ok {
			t.Errorf("%s: %v", address, err)
		}
	}
}

func TestCommand(t *testing.T) {
	args := []string{"db", "call", "set", `["it's","$(x)"]`}
	for _, c := range []struct {
		context Context
		want    []string
	}{
		{Context{Docker: "box"}, append([]string{"docker", "exec", "-i", "-u", "ssdiskdb", "box", "ssdiskdb"}, args...)},
		{Context{SSH: "me@db"}, []string{"ssh", "-T", "--", "me@db", `ssdiskdb db call set '["it'\''s","$(x)"]'`}},
		{Context{SSH: "db", Sudo: true, Docker: "box"}, []string{"ssh", "-T", "--", "db", `sudo -n docker exec -i -u ssdiskdb box ssdiskdb db call set '["it'\''s","$(x)"]'`}},
	} {
		if got := c.context.Command(args); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%v:\n got %q\nwant %q", c.context, got, c.want)
		}
	}
}
