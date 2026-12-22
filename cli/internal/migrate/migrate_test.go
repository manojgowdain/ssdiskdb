package migrate

import (
	"bufio"
	"encoding/base64"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/resp"
)

func init() { sleep = func(time.Duration) {} }

// fakeRedis speaks just enough RESP for edge cases a real server cannot easily produce.
func fakeRedis(t *testing.T, handle func(name string, args [][]byte) string) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer func() { _ = c.Close() }()
				r := bufio.NewReader(c)
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					n, _ := strconv.Atoi(strings.TrimSpace(line[1:]))
					args := make([][]byte, n)
					for i := range args {
						l, _ := r.ReadString('\n')
						size, _ := strconv.Atoi(strings.TrimSpace(l[1:]))
						b := make([]byte, size+2)
						if _, err := ioReadFull(r, b); err != nil {
							return
						}
						args[i] = b[:size]
					}
					reply := handle(strings.ToUpper(string(args[0])), args[1:])
					if reply == "" {
						reply = "-ERR unknown command\r\n"
					}
					if _, err := c.Write([]byte(reply)); err != nil {
						return
					}
				}
			}(conn)
		}
	}()
	return "redis://" + ln.Addr().String()
}

func ioReadFull(r *bufio.Reader, b []byte) (int, error) {
	n := 0
	for n < len(b) {
		m, err := r.Read(b[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

func bulk(v []byte) string { return fmt.Sprintf("$%d\r\n%s\r\n", len(v), v) }
func arr(items ...string) string {
	return fmt.Sprintf("*%d\r\n%s", len(items), strings.Join(items, ""))
}

// memTarget is an in-memory Target.
type memTarget struct {
	mu   sync.Mutex
	data map[string]any // []byte, map[string][]byte, [][]byte (list), map[string]bool (set), map[string]float64
	ttl  map[string]int64
}

func newMem() *memTarget { return &memTarget{data: map[string]any{}, ttl: map[string]int64{}} }

func (m *memTarget) Description() string { return "memory" }
func (m *memTarget) Close() error        { return nil }
func (m *memTarget) Exists(k string) (bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	_, ok := m.data[k]
	return ok, nil
}
func (m *memTarget) Delete(k string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.data, k)
	delete(m.ttl, k)
	return nil
}
func (m *memTarget) set(k string, v any, ttl int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.data[k] = v
	if ttl > 0 {
		m.ttl[k] = ttl
	}
	return nil
}
func (m *memTarget) WriteString(k string, v []byte, ttl int64) error { return m.set(k, v, ttl) }
func (m *memTarget) WriteHash(k string, f []Field, ttl int64) error {
	h := map[string][]byte{}
	for _, x := range f {
		h[string(x.Name)] = x.Value
	}
	return m.set(k, h, ttl)
}
func (m *memTarget) WriteList(k string, items [][]byte, ttl int64) error {
	m.mu.Lock()
	old, _ := m.data[k].([][]byte)
	m.mu.Unlock()
	return m.set(k, append(old, items...), ttl)
}
func (m *memTarget) WriteSet(k string, items [][]byte, ttl int64) error {
	s := map[string]bool{}
	for _, x := range items {
		s[string(x)] = true
	}
	return m.set(k, s, ttl)
}
func (m *memTarget) WriteZset(k string, f []Field, ttl int64) error {
	z := map[string]float64{}
	for _, x := range f {
		z[string(x.Name)] = x.Score
	}
	return m.set(k, z, ttl)
}
func (m *memTarget) Type(k string) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch m.data[k].(type) {
	case []byte:
		return "string", nil
	case map[string][]byte:
		return "hash", nil
	case [][]byte:
		return "list", nil
	case map[string]bool:
		return "set", nil
	case map[string]float64:
		return "zset", nil
	}
	return "none", nil
}
func (m *memTarget) PTTL(k string) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if t, ok := m.ttl[k]; ok {
		return t, nil
	}
	return -1, nil
}
func (m *memTarget) ReadString(k string) ([]byte, bool, error) {
	v, ok := m.data[k].([]byte)
	return v, ok, nil
}
func (m *memTarget) ReadHash(k string) (map[string][]byte, error) {
	v, _ := m.data[k].(map[string][]byte)
	return v, nil
}
func (m *memTarget) ReadList(k string) ([][]byte, error) { v, _ := m.data[k].([][]byte); return v, nil }
func (m *memTarget) ReadSet(k string) ([][]byte, error) {
	var out [][]byte
	for x := range m.data[k].(map[string]bool) {
		out = append(out, []byte(x))
	}
	return out, nil
}
func (m *memTarget) ReadZset(k string) (map[string]float64, error) {
	v, _ := m.data[k].(map[string]float64)
	return v, nil
}
func (m *memTarget) Count() (int64, error) { return int64(len(m.data)), nil }

// smallRedis serves a fixed keyspace: str (TTL), list, zset and a stream.
func smallRedis(t *testing.T) *Source {
	url := fakeRedis(t, func(name string, args [][]byte) string {
		key := ""
		if len(args) > 0 {
			key = string(args[0])
		}
		switch name {
		case "SCAN":
			return arr(bulk([]byte("0")), arr(bulk([]byte("str")), bulk([]byte("list")), bulk([]byte("zs")), bulk([]byte("events"))))
		case "TYPE":
			return "+" + map[string]string{"str": "string", "list": "list", "zs": "zset", "events": "stream"}[key] + "\r\n"
		case "PTTL":
			if key == "str" {
				return ":600000\r\n"
			}
			return ":-1\r\n"
		case "GET":
			return bulk([]byte("hello"))
		case "LRANGE":
			return arr(bulk([]byte("x")), bulk([]byte("y")), bulk([]byte("x")))
		case "ZRANGE":
			return arr(bulk([]byte("m")), bulk([]byte("1.5")))
		}
		return ""
	})
	c, err := resp.Dial(url, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return &Source{Client: c}
}

func TestMigrateConflictsDryRunAndVerify(t *testing.T) {
	src := smallRedis(t)
	dst := newMem()
	_ = dst.WriteString("str", []byte("already here"), 0)

	dry, err := Migrate(src, dst, Options{DryRun: true})
	if err != nil || dry.Totals.Migrated != 2 || dry.Totals.SkippedExisting != 1 || dry.Totals.Unsupported != 1 {
		t.Fatalf("dry run = %+v, %v", dry, err)
	}
	if ok, _ := dst.Exists("list"); ok {
		t.Fatal("a dry run writes nothing")
	}
	skip, _ := Migrate(src, dst, Options{})
	if len(skip.SkippedExisting) != 1 || skip.SkippedExisting[0] != "str" || string(dst.data["str"].([]byte)) != "already here" {
		t.Fatalf("skip = %+v", skip)
	}
	if skip.Unsupported[0] != (KeyType{"events", "stream"}) {
		t.Fatalf("unsupported = %+v", skip.Unsupported)
	}
	over, _ := Migrate(src, dst, Options{OnConflict: "overwrite"})
	if over.Totals.Migrated != 3 || string(dst.data["str"].([]byte)) != "hello" || len(dst.data["list"].([][]byte)) != 3 {
		t.Fatalf("overwrite must replace, not append: %+v %q", over.Totals, dst.data["list"])
	}
	if dst.ttl["str"] < 590000 {
		t.Fatalf("ttl = %d", dst.ttl["str"])
	}
	fail, _ := Migrate(src, dst, Options{OnConflict: "fail"})
	if !fail.Aborted || !strings.Contains(fail.Failed[len(fail.Failed)-1].Error, "already exists in the target") {
		t.Fatalf("fail = %+v", fail)
	}
	v, err := Verify(src, dst, VerifyOptions{})
	if err != nil || !v.OK || v.Matched != 3 || v.Counts["unsupported"] != 1 {
		t.Fatalf("verify = %+v, %v", v, err)
	}
	_ = dst.Delete("list")
	dst.data["zs"] = map[string]float64{"m": 2}
	delete(dst.ttl, "str")
	v, _ = Verify(src, dst, VerifyOptions{})
	if v.OK || len(v.Missing) != 1 || v.Missing[0] != "list" || v.ValueMismatch[0].Key != "zs" || v.TTLMismatch[0].Key != "str" {
		t.Fatalf("differences = %+v", v)
	}
	if _, err := Migrate(src, dst, Options{OnConflict: "merge"}); err == nil {
		t.Fatal("bad conflict policy accepted")
	}
}

// Port of "edge cases from real Redis" in legacy/node-0.x/tests/redis-migration.test.js.
func TestEdgeCasesInfiniteScoresBinaryKeysTransientErrorsCommands(t *testing.T) {
	binaryKey := []byte{0xc3, 0x28}
	var mu sync.Mutex
	flaky := 1
	url := fakeRedis(t, func(name string, args [][]byte) string {
		mu.Lock()
		defer mu.Unlock()
		switch name {
		case "SCAN":
			return arr(bulk([]byte("0")), arr(bulk([]byte("inf-z")), bulk(binaryKey), bulk([]byte("flaky"))))
		case "TYPE":
			if string(args[0]) == "inf-z" {
				return "+zset\r\n"
			}
			return "+string\r\n"
		case "PTTL":
			return ":-1\r\n"
		case "ZRANGE":
			return arr(bulk([]byte("a")), bulk([]byte("inf")))
		case "GET":
			if flaky > 0 {
				flaky--
				return "-LOADING Redis is loading the dataset in memory\r\n"
			}
			return bulk([]byte("recovered"))
		case "INFO":
			return bulk([]byte("# Commandstats\r\ncmdstat_get:calls=10,usec=1\r\ncmdstat_function|load:calls=2,usec=1\r\ncmdstat_client|setinfo:calls=4,usec=1\r\n"))
		}
		return ""
	})
	c, err := resp.Dial(url, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close() }()
	src := &Source{Client: c}
	dst := newMem()
	r, err := Migrate(src, dst, Options{Retries: 2, Concurrency: 1})
	if err != nil || r.Totals.Migrated != 1 || string(dst.data["flaky"].([]byte)) != "recovered" {
		t.Fatalf("a transient error is retried: %+v, %v", r, err)
	}
	errs := map[string]string{}
	for _, f := range r.Failed {
		errs[f.Key] = f.Error
	}
	if r.Totals.Failed != 2 || !strings.Contains(errs["inf-z"], "not finite") || !strings.Contains(errs["base64:"+base64.StdEncoding.EncodeToString(binaryKey)], "binary") {
		t.Fatalf("failures = %+v", r.Failed)
	}
	cmds, err := AnalyzeCommands(src)
	if err != nil || len(cmds.Unsupported) != 1 || cmds.Unsupported[0].Command != "FUNCTION" {
		t.Fatalf("commands = %+v, %v", cmds, err)
	}
	if cmds.Commands[0] != (CommandUsage{"GET", 10, true}) || cmds.Commands[1] != (CommandUsage{"CLIENT", 4, true}) {
		t.Fatalf("order = %+v", cmds.Commands)
	}
}

func TestCommandTableMatchesEngine(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "engine", "crates", "ssdb-server", "src", "resp", "data_commands.rs"))
	if err != nil {
		t.Skip("engine source not found:", err)
	}
	m := regexp.MustCompile(`const COMMANDS: &str = "([^"]+)";`).FindSubmatch(src)
	if m == nil || string(m[1]) != commands {
		t.Fatal("commands differs from COMMANDS in engine/crates/ssdb-server/src/resp/data_commands.rs; copy it")
	}
}

func TestParseURLAndRedact(t *testing.T) {
	tg, err := resp.ParseURL("rediss://user:p%40ss@cache.example:6380/2")
	if err != nil || !tg.Secure || tg.Username != "user" || tg.Password != "p@ss" || tg.Port != 6380 || tg.Database != 2 {
		t.Fatalf("parse = %+v, %v", tg, err)
	}
	if got := resp.Redact("redis://user:secret@h:1"); got != "redis://user:***@h:1" {
		t.Fatalf("redact = %q", got)
	}
	if _, err := resp.ParseURL("http://h"); err == nil {
		t.Fatal("http accepted")
	}
}
