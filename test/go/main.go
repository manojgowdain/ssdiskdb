// End-to-end test of the published Go client (github.com/manojgowdain/ssdiskdb-go)
// and go-redis against a running SSDiskDB 0.5 server. Reads ../.env.
package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"reflect"
	"sort"
	"strings"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
	"github.com/redis/go-redis/v9"
)

const P = "go:"

type result struct {
	ok        bool
	name, why string
}

var results []result

func check(name string, fn func() error) {
	err := fn()
	if err != nil {
		results = append(results, result{false, name, err.Error()})
		return
	}
	results = append(results, result{true, name, ""})
}

func eq(got, want any) error {
	if !reflect.DeepEqual(got, want) {
		return fmt.Errorf("expected %#v, got %#v", want, got)
	}
	return nil
}

// all returns the first error in errs, so a check can chain steps.
func all(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// loadEnv reads ../.env if it exists; variables already set win (conformance/run.mjs sets them).
func loadEnv() map[string]string {
	env := map[string]string{}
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
	return env
}

type User struct {
	Name string `json:"name"`
	N    int    `json:"n"`
}

func native(ctx context.Context, db *ssdiskdb.Client) {
	check("strings: Set/GetAs struct", func() error {
		if _, err := db.Set(ctx, P+"user", User{"Asha", 1}); err != nil {
			return err
		}
		u, err := ssdiskdb.GetAs[User](ctx, db, P+"user")
		return all(err, eq(u, User{"Asha", 1}))
	})
	check("strings: missing key is ErrNotFound", func() error {
		_, err := db.Get(ctx, P+"missing")
		if !errors.Is(err, ssdiskdb.ErrNotFound) {
			return fmt.Errorf("expected ErrNotFound, got %v", err)
		}
		return nil
	})
	check("strings: IfNotExists refuses existing", func() error {
		ok, err := db.Set(ctx, P+"user", 1, ssdiskdb.IfNotExists())
		return all(err, eq(ok, false))
	})
	check("strings: MSet/MGet", func() error {
		_, err := db.MSet(ctx, map[string]any{P + "a": 1, P + "b": "two"})
		vals, err2 := db.MGet(ctx, P+"a", P+"b", P+"nope")
		return all(err, err2, eq(vals, []any{float64(1), "two", nil}))
	})
	check("ttl: TTL option and TTL()", func() error {
		_, err := db.Set(ctx, P+"t", "x", ssdiskdb.TTL(time.Minute))
		d, err2 := db.TTL(ctx, P+"t")
		if err := all(err, err2); err != nil {
			return err
		}
		if d <= 0 || d > time.Minute {
			return fmt.Errorf("ttl out of range: %v", d)
		}
		return nil
	})
	check("ttl: Persist -> NoExpiry", func() error {
		_, err := db.Persist(ctx, P+"t")
		d, err2 := db.TTL(ctx, P+"t")
		return all(err, err2, eq(d < 0, true))
	})
	check("ttl: key actually expires", func() error {
		_, err := db.Set(ctx, P+"short", 1, ssdiskdb.TTL(300*time.Millisecond))
		time.Sleep(1200 * time.Millisecond)
		_, err2 := db.Get(ctx, P+"short")
		if !errors.Is(err2, ssdiskdb.ErrNotFound) {
			return fmt.Errorf("expected expired key, got err=%v", err2)
		}
		return err
	})
	check("counters: Incr/IncrBy/Decr", func() error {
		a, e1 := db.Incr(ctx, P+"views")
		b, e2 := db.IncrBy(ctx, P+"views", 5)
		c, e3 := db.Decr(ctx, P+"views")
		return all(e1, e2, e3, eq([]int64{a, b, c}, []int64{1, 6, 5}))
	})
	check("hashes: HSet/HGetAll/HIncrBy", func() error {
		e1 := db.HSet(ctx, P+"h", "f", "v")
		e2 := db.HSet(ctx, P+"h", "n", 2)
		m, e3 := db.HGetAll(ctx, P+"h")
		n, e4 := db.HIncrBy(ctx, P+"h", "n", 3)
		return all(e1, e2, e3, e4, eq(m, map[string]any{"f": "v", "n": float64(2)}), eq(n, int64(5)))
	})
	check("lists: RPush/LRange/LPop", func() error {
		n, e1 := db.RPush(ctx, P+"l", "a", "b", "c")
		r, e2 := db.LRange(ctx, P+"l", 0, -1)
		p, e3 := db.LPop(ctx, P+"l")
		return all(e1, e2, e3, eq(n, int64(3)), eq(r, []any{"a", "b", "c"}), eq(p, "a"))
	})
	check("sets: SAdd/SMembers/SIsMember", func() error {
		n, e1 := db.SAdd(ctx, P+"s", "x", "y", "x")
		m, e2 := db.SMembers(ctx, P+"s")
		in, e3 := db.SIsMember(ctx, P+"s", "x")
		got := []string{}
		for _, v := range m {
			got = append(got, fmt.Sprint(v))
		}
		sort.Strings(got)
		return all(e1, e2, e3, eq(n, int64(2)), eq(got, []string{"x", "y"}), eq(in, true))
	})
	check("zsets: ZRevRangeWithScores/ZRangeByScore/ZRank", func() error {
		for m, s := range map[string]float64{"a": 1, "b": 3, "c": 2} {
			if err := db.ZSet(ctx, P+"z", m, s); err != nil {
				return err
			}
		}
		top, e1 := db.ZRevRangeWithScores(ctx, P+"z", 0, 1)
		mid, e2 := db.ZRangeByScore(ctx, P+"z", ssdiskdb.ScoreRange{Min: "1", Max: "2"})
		inc, e3 := db.ZIncrBy(ctx, P+"z", "a", 10)
		rank, e4 := db.ZRank(ctx, P+"z", "a")
		return all(e1, e2, e3, e4,
			eq(top, []ssdiskdb.ScoredMember{{Member: "b", Score: 3}, {Member: "c", Score: 2}}),
			eq(mid, []string{"a", "c"}), eq(inc, float64(11)), eq(rank, int64(2)))
	})
	check("json: JSONSet/JSONGet path", func() error {
		e1 := db.JSONSet(ctx, P+"j", "$", map[string]any{"u": map[string]any{"name": "Ada"}})
		v, e2 := db.JSONGet(ctx, P+"j", "$.u.name")
		return all(e1, e2, eq(v, "Ada"))
	})
	check("streams: XAdd/XRange", func() error {
		_, e1 := db.XAdd(ctx, P+"x", "*", map[string]any{"e": "click"})
		r, e2 := db.XRange(ctx, P+"x", "-", "+", 0)
		return all(e1, e2, eq(len(r), 1))
	})
	check("geo: GeoAdd/GeoSearch", func() error {
		n, e1 := db.GeoAdd(ctx, P+"g", ssdiskdb.GeoMember{Longitude: 77.59, Latitude: 12.97, Member: "blr"}, ssdiskdb.GeoMember{Longitude: 72.87, Latitude: 19.07, Member: "bom"})
		r, e2 := db.GeoSearch(ctx, P+"g", 77.6, 12.97, 50, "km")
		return all(e1, e2, eq(n, int64(2)), eq(r, []string{"blr"}))
	})
	check("bitmaps: SetBit/BitCount", func() error {
		_, e1 := db.SetBit(ctx, P+"bits", 7, 1)
		_, e2 := db.SetBit(ctx, P+"bits", 9, 1)
		n, e3 := db.BitCount(ctx, P+"bits")
		return all(e1, e2, e3, eq(n, int64(2)))
	})
	check("atomic: passing and failing checks", func() error {
		r1, e1 := db.Atomic(ctx, []ssdiskdb.Check{ssdiskdb.CheckExists(P+"acct", false)}, ssdiskdb.SetOp(P+"acct", 100))
		r2, e2 := db.Atomic(ctx, []ssdiskdb.Check{ssdiskdb.CheckEquals(P+"acct", 999)}, ssdiskdb.SetOp(P+"acct", 0))
		v, e3 := db.Get(ctx, P+"acct")
		return all(e1, e2, e3, eq(r1.OK, true), eq(r2.OK, false), eq(v, float64(100)))
	})
	check("cas: match / mismatch", func() error {
		a, e1 := db.Cas(ctx, P+"acct", 100, 90)
		b, e2 := db.Cas(ctx, P+"acct", 100, 80)
		return all(e1, e2, eq(a, true), eq(b, false))
	})
	check("scan: ScanIter match", func() error {
		it := db.ScanIter(ssdiskdb.ScanKeysOptions{Match: P + "*"})
		n := 0
		for it.Next(ctx) {
			n++
		}
		if it.Err() != nil {
			return it.Err()
		}
		if n < 10 {
			return fmt.Errorf("expected >=10 keys, got %d", n)
		}
		return nil
	})
	check("errors: Incr on text is OperationError", func() error {
		_, err := db.Incr(ctx, P+"b")
		var op *ssdiskdb.OperationError
		if !errors.As(err, &op) {
			return fmt.Errorf("expected *OperationError, got %v", err)
		}
		return nil
	})
}

func goRedis(ctx context.Context, url string, protocol int) {
	opt, err := redis.ParseURL(url)
	if err != nil {
		check(fmt.Sprintf("go-redis p%d: ParseURL", protocol), func() error { return err })
		return
	}
	opt.Protocol = protocol
	r := redis.NewClient(opt)
	defer r.Close()
	k := fmt.Sprintf("%sredis%d", P, protocol)
	name := func(s string) string { return fmt.Sprintf("go-redis p%d: %s", protocol, s) }
	check(name("ping/handshake"), func() error { return r.Ping(ctx).Err() })
	check(name("set/get EX"), func() error {
		e1 := r.Set(ctx, k, "Ada", time.Hour).Err()
		v, e2 := r.Get(ctx, k).Result()
		t, e3 := r.TTL(ctx, k).Result()
		return all(e1, e2, e3, eq(v, "Ada"), eq(t > 0 && t <= time.Hour, true))
	})
	check(name("hash"), func() error {
		e1 := r.HSet(ctx, k+":h", "a", "1").Err()
		m, e2 := r.HGetAll(ctx, k+":h").Result()
		return all(e1, e2, eq(m, map[string]string{"a": "1"}))
	})
	check(name("zset withscores"), func() error {
		e1 := r.ZAdd(ctx, k+":z", redis.Z{Score: 2, Member: "m"}).Err()
		z, e2 := r.ZRangeWithScores(ctx, k+":z", 0, -1).Result()
		return all(e1, e2, eq(len(z), 1), eq(z[0].Member, "m"), eq(z[0].Score, 2.0))
	})
	check(name("TxPipelined MULTI/EXEC"), func() error {
		var a, b *redis.IntCmd
		_, err := r.TxPipelined(ctx, func(p redis.Pipeliner) error {
			a = p.Incr(ctx, k+":c")
			b = p.Incr(ctx, k+":c")
			return nil
		})
		return all(err, eq(a.Val(), int64(1)), eq(b.Val(), int64(2)))
	})
	check(name("SCAN iterator"), func() error {
		it := r.Scan(ctx, 0, k+"*", 100).Iterator()
		n := 0
		for it.Next(ctx) {
			n++
		}
		return all(it.Err(), eq(n >= 4, true))
	})
	check(name("pub/sub"), func() error {
		sub := r.Subscribe(ctx, k+":ch")
		defer sub.Close()
		if _, err := sub.Receive(ctx); err != nil {
			return err
		}
		if err := r.Publish(ctx, k+":ch", "hi").Err(); err != nil {
			return err
		}
		select {
		case m := <-sub.Channel():
			return eq(m.Payload, "hi")
		case <-time.After(3 * time.Second):
			return errors.New("no message within 3s")
		}
	})
	r.Del(ctx, k, k+":h", k+":z", k+":c")
}

func main() {
	ctx := context.Background()
	env := loadEnv()
	db, err := ssdiskdb.Connect(ctx, env["SSDISKDB_URL"])
	if err != nil {
		fmt.Println("FAIL  connect:", err)
		os.Exit(1)
	}
	defer db.Close()

	native(ctx, db)

	db.Set(ctx, P+"shared", "hello")
	check("cross: native -> go-redis same server ID", func() error {
		opt, _ := redis.ParseURL(env["REDIS_URL"])
		r := redis.NewClient(opt)
		defer r.Close()
		v, err := r.Get(ctx, P+"shared").Result()
		return all(err, eq(v, "hello"))
	})
	if env["SSDISKDB_OTHER_URL"] == "" {
		fmt.Fprintln(os.Stderr, "SSDISKDB_OTHER_URL not set, isolation check skipped")
	} else {
		check("isolation: other server ID cannot see key", func() error {
			other, err := ssdiskdb.Connect(ctx, env["SSDISKDB_OTHER_URL"])
			if err != nil {
				return err
			}
			defer other.Close()
			_, err = other.Get(ctx, P+"shared")
			if !errors.Is(err, ssdiskdb.ErrNotFound) {
				return fmt.Errorf("expected ErrNotFound, got %v", err)
			}
			return nil
		})
	}
	check("auth: wrong API key is refused", func() error {
		_, err := ssdiskdb.Connect(ctx, strings.Replace(env["SSDISKDB_URL"], "ssdb_", "ssdb_wrong", 1))
		if !errors.Is(err, ssdiskdb.ErrAuthentication) {
			return fmt.Errorf("expected ErrAuthentication, got %v", err)
		}
		return nil
	})
	check("go-redis: wrong API key gets WRONGPASS", func() error {
		opt, _ := redis.ParseURL(strings.Replace(env["REDIS_URL"], "ssdb_", "ssdb_wrong", 1))
		r := redis.NewClient(opt)
		defer r.Close()
		err := r.Ping(ctx).Err()
		if err == nil || !strings.Contains(err.Error(), "WRONGPASS") {
			return fmt.Errorf("expected WRONGPASS, got %v", err)
		}
		return nil
	})
	for _, p := range []int{2, 3} {
		goRedis(ctx, env["REDIS_URL"], p)
	}

	keys, _ := db.Keys(ctx, P+"*")
	for _, k := range keys {
		db.Del(ctx, k)
	}

	failed := 0
	for _, r := range results {
		status := "PASS"
		if !r.ok {
			status = "FAIL"
			failed++
		}
		line := fmt.Sprintf("%s  %s", status, r.name)
		if r.why != "" {
			line += "  -- " + r.why
		}
		fmt.Println(line)
	}
	fmt.Printf("\ngo: %d/%d passed\n", len(results)-failed, len(results))
	if failed > 0 {
		os.Exit(1)
	}
}
