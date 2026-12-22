// SSDiskDB e2e for ssdiskdb-go and go-redis. SSDISKDB_URL selects the transport.
// go run ./run              full suite
// go run ./run shared-write  writes e2e:shared:from-go (for the cross-language check)
// go run ./run shared-read   reads the keys the other languages wrote
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"reflect"
	"runtime"
	"sort"
	"strings"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
	"github.com/redis/go-redis/v9"
)

type result struct {
	Feature string `json:"feature"`
	OK      bool   `json:"ok"`
	Detail  string `json:"detail"`
}

type chk struct{ f []string }

func (c *chk) eq(label string, a, b any) {
	if !reflect.DeepEqual(a, b) {
		c.f = append(c.f, fmt.Sprintf("%s: expected %#v, got %#v", label, b, a))
	}
}
func (c *chk) ok(label string, cond bool, a any) {
	if !cond {
		c.f = append(c.f, fmt.Sprintf("%s: got %#v", label, a))
	}
}
func (c *chk) noerr(label string, err error) {
	if err != nil {
		c.f = append(c.f, fmt.Sprintf("%s: %v", label, err))
	}
}

func must[T any](v T, _ error) T { return v }

var env = map[string]string{}

// loadEnv reads ../.env if it exists; variables already set win (conformance/run.mjs sets them).
func loadEnv() {
	if f, err := os.Open("../.env"); err == nil {
		defer f.Close()
		s := bufio.NewScanner(f)
		for s.Scan() {
			if k, v, ok := strings.Cut(s.Text(), "="); ok {
				env[k] = v
			}
		}
	}
	for _, kv := range os.Environ() {
		if k, v, ok := strings.Cut(kv, "="); ok && v != "" && (strings.HasPrefix(k, "SSDISKDB_") || k == "REDIS_URL") {
			env[k] = v
		}
	}
}

// url is the connection URI for a server ID and key: SSDISKDB_URL with its key and ID
// swapped in, or 127.0.0.1:8971 when SSDISKDB_URL is not set.
func url(id, key string) string {
	if base := env["SSDISKDB_URL"]; base != "" {
		return strings.Replace(strings.Replace(base, env["SSDISKDB_API_KEY"]+"@", key+"@", 1),
			"/"+env["SSDISKDB_SERVER_ID"], "/"+id, 1)
	}
	return fmt.Sprintf("ssdiskdb://%s@127.0.0.1:8971/%s", key, id)
}

func suite(ctx context.Context, db *ssdiskdb.Client, p string) []result {
	var res []result
	t := func(name string, fn func(c *chk)) {
		c := &chk{}
		func() {
			defer func() {
				if r := recover(); r != nil {
					c.f = append(c.f, fmt.Sprint("panic: ", r))
				}
			}()
			fn(c)
		}()
		res = append(res, result{name, len(c.f) == 0, strings.Join(c.f, "; ")})
	}

	t("strings_ttl", func(c *chk) {
		type User struct {
			Name string `json:"name"`
		}
		_, err := db.Set(ctx, p+"user:1", User{"Asha"}, ssdiskdb.TTL(time.Minute))
		c.noerr("set", err)
		u, err := ssdiskdb.GetAs[User](ctx, db, p+"user:1")
		c.noerr("GetAs", err)
		c.eq("GetAs", u.Name, "Asha")
		_, err = db.Get(ctx, p+"missing")
		c.ok("missing -> ErrNotFound", errors.Is(err, ssdiskdb.ErrNotFound), err)
		_, err = db.Set(ctx, p+"bin", []byte{0, 1, 255})
		c.noerr("set bytes", err)
		c.eq("bytes", must(db.Get(ctx, p+"bin")), []byte{0, 1, 255})
		ttl, _ := db.TTL(ctx, p+"user:1")
		c.ok("ttl ~1m", ttl > 50*time.Second && ttl <= time.Minute, ttl)
		c.eq("ttl none", must(db.TTL(ctx, p+"bin")), ssdiskdb.NoExpiry)
		_, err = db.TTL(ctx, p+"missing")
		c.ok("ttl missing -> ErrNotFound", errors.Is(err, ssdiskdb.ErrNotFound), err)
		_, _ = db.Set(ctx, p+"short", "v", ssdiskdb.TTL(1200*time.Millisecond))
		c.eq("persist", must(db.Persist(ctx, p+"user:1")), true)
		c.eq("ttl after persist", must(db.TTL(ctx, p+"user:1")), ssdiskdb.NoExpiry)
		c.eq("expire", must(db.Expire(ctx, p+"bin", time.Hour)), true)
		time.Sleep(1500 * time.Millisecond)
		c.eq("expired exists", must(db.Exists(ctx, p+"short")), false)
		_, err = db.MSet(ctx, map[string]any{p + "m1": 1, p + "m2": "two"})
		c.noerr("mset", err)
		c.eq("mget", must(db.MGet(ctx, p+"m1", p+"m2", p+"mx")), []any{float64(1), "two", nil})
		c.eq("type", must(db.Type(ctx, p+"m1")), "string")
		c.eq("del", must(db.Del(ctx, p+"m1")), true)
		c.eq("del missing", must(db.Del(ctx, p+"m1")), false)
	})
	t("counters", func(c *chk) {
		c.eq("incr", must(db.Incr(ctx, p+"views")), int64(1))
		c.eq("incr", must(db.Incr(ctx, p+"views")), int64(2))
	})
	t("hashes", func(c *chk) {
		c.noerr("hset", db.HSet(ctx, p+"profile", "role", "admin"))
		_, err := db.HMSet(ctx, p+"profile", map[string]any{"age": 30})
		c.noerr("hmset", err)
		c.eq("hgetall", must(db.HGetAll(ctx, p+"profile")), map[string]any{"role": "admin", "age": float64(30)})
	})
	t("lists", func(c *chk) {
		c.eq("rpush", must(db.RPush(ctx, p+"q", "a", "b")), int64(2))
		c.eq("lpop", must(db.LPop(ctx, p+"q")), "a")
		c.eq("lrange", must(db.LRange(ctx, p+"q", 0, -1)), []any{"b"})
	})
	t("sets", func(c *chk) {
		c.eq("sadd", must(db.SAdd(ctx, p+"s", "x", "y", "x")), int64(2))
		m := must(db.SMembers(ctx, p+"s"))
		got := []string{}
		for _, v := range m {
			got = append(got, fmt.Sprint(v))
		}
		sort.Strings(got)
		c.eq("smembers", got, []string{"x", "y"})
	})
	t("sorted_sets", func(c *chk) {
		c.noerr("zset", db.ZSet(ctx, p+"scores", "asha", 10))
		c.noerr("zset", db.ZSet(ctx, p+"scores", "lin", 20))
		c.eq("zrevrange ws", must(db.ZRevRangeWithScores(ctx, p+"scores", 0, 9)), []ssdiskdb.ScoredMember{{"lin", 20}, {"asha", 10}})
		c.eq("zrangebyscore", must(db.ZRangeByScore(ctx, p+"scores", ssdiskdb.ScoreRange{Min: "(10", Max: "+inf"})), []string{"lin"})
	})
	t("json", func(c *chk) {
		c.noerr("jsonset", db.JSONSet(ctx, p+"doc", "$", map[string]any{"user": map[string]any{"name": "Asha"}}))
		c.eq("jsonget", must(db.JSONGet(ctx, p+"doc", "$.user.name")), "Asha")
		_, err := db.JSONGet(ctx, p+"doc", "$.user.nope")
		c.ok("missing path -> ErrNotFound", errors.Is(err, ssdiskdb.ErrNotFound), err)
	})
	t("streams", func(c *chk) {
		id1 := must(db.XAdd(ctx, p+"x", "*", map[string]any{"e": "a"}))
		id2 := must(db.XAdd(ctx, p+"x", "*", map[string]any{"e": "b"}))
		r := must(db.XRange(ctx, p+"x", "-", "+", 0))
		c.eq("xrange len", len(r), 2)
		rd := must(db.XRead(ctx, map[string]string{p + "x": id1}, 0))
		ids := []string{}
		for _, e := range rd[p+"x"] {
			ids = append(ids, e.ID)
		}
		c.eq("xread", ids, []string{id2})
	})
	t("geo", func(c *chk) {
		c.eq("geoadd", must(db.GeoAdd(ctx, p+"g", ssdiskdb.GeoMember{77.5946, 12.9716, "blr"}, ssdiskdb.GeoMember{78.4867, 17.385, "hyd"})), int64(2))
		d := must(db.GeoDist(ctx, p+"g", "blr", "hyd", "km"))
		c.ok("geodist", d > 480 && d < 520, d)
		c.eq("geosearch", must(db.GeoSearch(ctx, p+"g", 77.6, 12.97, 50, "km")), []string{"blr"})
	})
	t("atomic_cas", func(c *chk) {
		_, _ = db.Set(ctx, p+"stock", 5)
		r, err := db.Atomic(ctx, []ssdiskdb.Check{ssdiskdb.CheckEquals(p+"stock", 5)}, ssdiskdb.IncrOp(p+"stock", -1), ssdiskdb.SetOp(p+"order:1", "reserved"))
		c.noerr("atomic", err)
		c.eq("atomic ok", r.OK, true)
		r, _ = db.Atomic(ctx, []ssdiskdb.Check{ssdiskdb.CheckEquals(p+"stock", 5)}, ssdiskdb.SetOp(p+"order:1", "NO"))
		c.eq("atomic fail", []any{r.OK, r.FailedCheck}, []any{false, 0})
		c.eq("order", must(db.Get(ctx, p+"order:1")), "reserved")
		c.eq("cas Missing", must(db.Cas(ctx, p+"version", ssdiskdb.Missing, 1)), true)
		c.eq("cas 1->2", must(db.Cas(ctx, p+"version", 1, 2)), true)
		c.eq("cas stale", must(db.Cas(ctx, p+"version", 1, 3)), false)
	})
	t("rate_limit", func(c *chk) {
		var allowed []bool
		var remaining []int
		var last ssdiskdb.RateLimitResult
		for i := 0; i < 4; i++ {
			r, err := db.RateLimit(ctx, p+"rl", ssdiskdb.RateLimitOptions{Limit: 3, Period: time.Minute})
			c.noerr("rateLimit", err)
			allowed, remaining, last = append(allowed, r.Allowed), append(remaining, r.Remaining), r
		}
		c.eq("allowed", allowed, []bool{true, true, true, false})
		c.eq("remaining", remaining, []int{2, 1, 0, 0})
		c.ok("retryAfter", last.RetryAfter > 0 && last.RetryAfter <= 20*time.Second, last.RetryAfter)
		c.eq("type", must(db.Type(ctx, p+"rl")), "ratelimit")
		_, err := db.RateLimit(ctx, p+"rl", ssdiskdb.RateLimitOptions{Limit: 0, Period: time.Second})
		c.ok("limit 0 refused", err != nil, err)
	})
	t("scan", func(c *chk) {
		for i := 0; i < 25; i++ {
			_, _ = db.Set(ctx, fmt.Sprintf("%sscan:%02d", p, i), i)
		}
		it := db.ScanIter(ssdiskdb.ScanKeysOptions{Match: p + "scan:*", Count: 10})
		n := 0
		for it.Next(ctx) {
			n++
		}
		c.noerr("iter", it.Err())
		c.eq("scan count", n, 25)
	})
	t("errors", func(c *chk) {
		_, _ = db.Set(ctx, p+"str", "abc")
		_, err := db.Incr(ctx, p+"str")
		var oe *ssdiskdb.OperationError
		c.ok("incr non-int -> OperationError 400", errors.As(err, &oe) && oe.Status == 400, err)
		_, err = db.Set(ctx, p+"big", int64(1)<<60)
		c.ok("big int refused", err != nil, err)
		_, err = ssdiskdb.Connect(ctx, url(env["SSDISKDB_SERVER_ID"], "wrong"))
		c.ok("bad key -> ErrAuthentication", errors.Is(err, ssdiskdb.ErrAuthentication), err)
		_, err = ssdiskdb.New("ssdiskdb+encry://k@127.0.0.1:8971/x")
		c.ok("encryption url -> ErrInvalidConfig", errors.Is(err, ssdiskdb.ErrInvalidConfig), err)
		_, err = ssdiskdb.Connect(ctx, url(env["SSDISKDB_SERVER_ID"], env["SSDISKDB_API_KEY"])[:0]+"ssdiskdb://k@127.0.0.1:1/x", ssdiskdb.WithTimeout(time.Second))
		var ce *ssdiskdb.ConnectionError
		c.ok("unreachable -> ConnectionError", errors.As(err, &ce), err)
		cctx, cancel := context.WithCancel(ctx)
		cancel()
		_, err = db.Get(cctx, p+"str")
		c.ok("cancelled ctx -> ConnectionError", errors.As(err, &ce), err)
	})
	// cleanup
	{
		it := db.ScanIter(ssdiskdb.ScanKeysOptions{Match: p + "*", Count: 1000})
		var keys []string
		for it.Next(ctx) {
			keys = append(keys, it.Key())
		}
		for _, k := range keys {
			_, _ = db.Del(ctx, k)
		}
		left := 0
		it = db.ScanIter(ssdiskdb.ScanKeysOptions{Match: p + "*", Count: 1000})
		for it.Next(ctx) {
			left++
		}
		res = append(res, result{"cleanup", left == 0, fmt.Sprintf(`{"found":%d,"remaining":%d}`, len(keys), left)})
	}
	return res
}

func goRedis(ctx context.Context) []result {
	var res []result
	p := "e2e:go-redis:"
	ru := env["SSDISKDB_REDIS_URL"]
	if ru == "" {
		ru = fmt.Sprintf("redis://%s:%s@127.0.0.1:6379", env["SSDISKDB_SERVER_ID"], env["SSDISKDB_API_KEY"])
	}
	opt, err := redis.ParseURL(ru)
	if err != nil {
		return []result{{"parse url", false, err.Error()}}
	}
	r := redis.NewClient(opt)
	defer r.Close()
	t := func(name string, fn func() error) {
		err := fn()
		d := ""
		if err != nil {
			d = err.Error()
		}
		res = append(res, result{name, err == nil, d})
	}
	want := func(a, b any) error {
		if !reflect.DeepEqual(a, b) {
			return fmt.Errorf("expected %#v, got %#v", b, a)
		}
		return nil
	}
	t("ping", func() error { return r.Ping(ctx).Err() })
	t("set/get ex", func() error {
		if err := r.Set(ctx, p+"a", "1", 100*time.Second).Err(); err != nil {
			return err
		}
		return want(r.Get(ctx, p+"a").Val(), "1")
	})
	t("ttl", func() error {
		d := r.TTL(ctx, p+"a").Val()
		if d < 90*time.Second || d > 100*time.Second {
			return fmt.Errorf("ttl %v", d)
		}
		return nil
	})
	t("hash", func() error {
		r.HSet(ctx, p+"h", "x", "1", "y", "2")
		return want(r.HGetAll(ctx, p+"h").Val(), map[string]string{"x": "1", "y": "2"})
	})
	t("list", func() error {
		r.RPush(ctx, p+"l", "a", "b")
		return want(r.LRange(ctx, p+"l", 0, -1).Val(), []string{"a", "b"})
	})
	t("zset", func() error {
		r.ZAdd(ctx, p+"z", redis.Z{Score: 1, Member: "a"}, redis.Z{Score: 2, Member: "b"})
		return want(r.ZRangeWithScores(ctx, p+"z", 0, -1).Val(), []redis.Z{{Score: 1, Member: "a"}, {Score: 2, Member: "b"}})
	})
	t("pipeline", func() error {
		cmds, err := r.Pipelined(ctx, func(pp redis.Pipeliner) error { pp.Incr(ctx, p+"c"); pp.Incr(ctx, p+"c"); return nil })
		if err != nil {
			return err
		}
		return want(cmds[1].(*redis.IntCmd).Val(), int64(2))
	})
	t("tx pipeline", func() error {
		_, err := r.TxPipelined(ctx, func(pp redis.Pipeliner) error { pp.Set(ctx, p+"t", "v", 0); return nil })
		if err != nil {
			return err
		}
		return want(r.Get(ctx, p+"t").Val(), "v")
	})
	t("watch", func() error {
		return r.Watch(ctx, func(tx *redis.Tx) error {
			n, _ := tx.Get(ctx, p+"c").Int()
			_, err := tx.TxPipelined(ctx, func(pp redis.Pipeliner) error { pp.Set(ctx, p+"c", n+1, 0); return nil })
			return err
		}, p+"c")
	})
	t("pubsub", func() error {
		sub := r.Subscribe(ctx, p+"ch")
		defer sub.Close()
		if _, err := sub.Receive(ctx); err != nil {
			return err
		}
		ch := sub.Channel()
		r.Publish(ctx, p+"ch", "hi")
		select {
		case m := <-ch:
			return want(m.Payload, "hi")
		case <-time.After(3 * time.Second):
			return errors.New("no message")
		}
	})
	t("scan", func() error {
		keys, _, err := r.Scan(ctx, 0, p+"*", 1000).Result()
		if err != nil {
			return err
		}
		if len(keys) < 6 {
			return fmt.Errorf("keys %v", keys)
		}
		return nil
	})
	t("cleanup", func() error {
		keys, _, _ := r.Scan(ctx, 0, p+"*", 1000).Result()
		if len(keys) > 0 {
			r.Del(ctx, keys...)
		}
		left, _, _ := r.Scan(ctx, 0, p+"*", 1000).Result()
		return want(len(left), 0)
	})
	return res
}

func main() {
	loadEnv()
	ctx := context.Background()
	sid, key := env["SSDISKDB_SERVER_ID"], env["SSDISKDB_API_KEY"]
	db, err := ssdiskdb.Connect(ctx, url(sid, key))
	if err != nil {
		fmt.Println("connect:", err)
		os.Exit(1)
	}
	defer db.Close()

	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "shared-write":
			_, err := db.Set(ctx, "e2e:shared:from-go", map[string]any{"lang": "go", "n": 42})
			fmt.Println("go wrote e2e:shared:from-go", err)
		case "shared-read":
			for _, k := range []string{"e2e:shared:from-go", "e2e:shared:from-python", "e2e:shared:from-node", "e2e:shared:from-redis"} {
				v, err := db.Get(ctx, k)
				b, _ := json.Marshal(v)
				fmt.Printf("go read %s = %s (err=%v)\n", k, b, err)
			}
		}
		return
	}

	all := map[string][]result{"go-native": suite(ctx, db, "e2e:go:"), "go-redis": goRedis(ctx)}
	fails := 0
	for _, name := range []string{"go-native", "go-redis"} {
		rs := all[name]
		n := 0
		for _, r := range rs {
			if r.OK {
				n++
			}
		}
		fmt.Printf("\n[%s] %d/%d passed\n", name, n, len(rs))
		for _, r := range rs {
			s := "PASS"
			if !r.OK {
				s = "FAIL"
				fails++
			}
			if r.Detail != "" {
				fmt.Printf("  %s %s  — %s\n", s, r.Feature, r.Detail)
			} else {
				fmt.Printf("  %s %s\n", s, r.Feature)
			}
		}
	}
	b, _ := json.MarshalIndent(all, "", "  ")
	_ = os.WriteFile("../results/go"+strings.TrimSuffix("-"+env["SSDISKDB_TRANSPORT"], "-")+".json", b, 0o644)
	fmt.Printf("\n%s: %d failing feature(s)\n", runtime.Version(), fails)
	if fails > 0 {
		os.Exit(1)
	}
}
