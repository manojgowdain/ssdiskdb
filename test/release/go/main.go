// Every feature through the published Go client. Run by ../run.mjs.
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"reflect"
	"sort"
	"strings"
	"sync"
	"time"

	ssdb "github.com/manojgowdain/ssdiskdb-go"
)

var ctx = context.Background()

func eq(got, want any) {
	if g, w := fmt.Sprintf("%#v", got), fmt.Sprintf("%#v", want); g != w && !reflect.DeepEqual(got, want) && fmt.Sprint(got) != fmt.Sprint(want) {
		panic("expected " + w + ", got " + g)
	}
}
func ok(err error) {
	if err != nil {
		panic(err)
	}
}
func must[T any](value T, err error) T { ok(err); return value }
func fails(err error) {
	if err == nil {
		panic("expected an error")
	}
}
func until(done func() bool, limit time.Duration) {
	for end := time.Now().Add(limit); !done(); time.Sleep(30 * time.Millisecond) {
		if time.Now().After(end) {
			panic("timed out")
		}
	}
}

func main() {
	transport, port, mode := os.Getenv("TRANSPORT"), "8972", ssdb.GRPC
	if transport == "http" {
		port, mode = "8971", ssdb.HTTP
	}
	key, p := os.Getenv("GO_KEY"), "go-"+transport+":"
	address := "ssdiskdb://" + key + "@localhost:" + port + "/go-app"
	db := must(ssdb.Connect(ctx, address, ssdb.WithTransport(mode)))
	defer db.Close()
	for _, k := range must(db.Keys(ctx, p+"*")) {
		must(db.Del(ctx, k))
	}
	for _, q := range []string{"jobs", "work", "retry"} {
		must(db.Queue(p + q).Delete(ctx))
	}
	missing := func(k string) {
		if _, err := db.Get(ctx, k); !errors.Is(err, ssdb.ErrNotFound) {
			panic(fmt.Sprint("expected ErrNotFound, got ", err))
		}
	}
	number := func(k string) int { return must(ssdb.GetAs[int](ctx, db, k)) }

	tests := []struct {
		name string
		run  func()
	}{
		{"strings", func() {
			for _, v := range []any{"text", 1.5, true, map[string]any{"a": "é😀"}, []byte{0, 255}} {
				must(db.Set(ctx, p+"v", v))
				eq(must(db.Get(ctx, p+"v")), v)
			}
			missing(p + "none")
			eq(must(db.Set(ctx, p+"s", "a", ssdb.IfNotExists())), true)
			eq(must(db.Set(ctx, p+"s", "b", ssdb.IfNotExists())), false)
			eq(must(db.Set(ctx, p+"zz", "b", ssdb.IfExists())), false)
			eq(must(db.Append(ctx, p+"s", "bc")), 3)
			eq(must(db.StrLen(ctx, p+"s")), 3)
			old, _, err := db.GetSet(ctx, p+"s", "x")
			ok(err)
			eq(old, "abc")
		}},
		{"cache", func() {
			loads := 0
			cached := func() {
				if _, err := db.Get(ctx, p+"cache"); errors.Is(err, ssdb.ErrNotFound) {
					loads++
					must(db.Set(ctx, p+"cache", 1, ssdb.TTL(400*time.Millisecond)))
				} else {
					ok(err)
				}
			}
			cached()
			cached()
			eq(loads, 1)
			time.Sleep(700 * time.Millisecond)
			cached()
			eq(loads, 2)
		}},
		{"expiry", func() {
			k := p + "t"
			must(db.Set(ctx, k, 1, ssdb.TTL(time.Minute)))
			must(db.Set(ctx, k, 2, ssdb.KeepTTL()))
			if must(db.TTL(ctx, k)) < 50*time.Second {
				panic("KeepTTL lost the expiry")
			}
			eq(must(db.Persist(ctx, k)), true)
			eq(must(db.Expire(ctx, k, 150*time.Millisecond)), true)
			time.Sleep(400 * time.Millisecond)
			missing(k)
		}},
		{"many", func() {
			eq(must(db.MSet(ctx, map[string]any{p + "m1": 1, p + "m2": 2})), 2)
			eq(must(db.MGet(ctx, p+"m1", p+"m2", p+"no")), []any{1, 2, nil})
			eq(must(db.MSetNX(ctx, map[string]any{p + "m1": 9, p + "m3": 9})), false)
			must(db.Batch(ctx, ssdb.SetOp(p+"m3", 3), ssdb.DeleteOp(p+"m1")))
			missing(p + "m1")
			eq(must(db.MDelete(ctx, p+"m2", p+"m3")), 2)
		}},
		{"keys", func() {
			must(db.Set(ctx, p+"k", 1))
			eq(must(db.Type(ctx, p+"k")), "string")
			ok(db.Rename(ctx, p+"k", p+"k2"))
			eq(must(db.Exists(ctx, p+"k")), false)
			eq(must(db.ScanKeys(ctx, ssdb.ScanKeysOptions{Match: p + "k*", Count: 1000})).Keys, []string{p + "k2"})
			eq(len(must(db.Scan(ctx, ssdb.ScanOptions{Prefix: p + "k"})).Entries), 1)
			eq(must(db.Unlink(ctx, p+"k2")), true)
		}},
		{"counters", func() {
			var wait sync.WaitGroup
			for range 200 {
				wait.Add(1)
				go func() { defer wait.Done(); _, _ = db.Incr(ctx, p+"c") }()
			}
			wait.Wait()
			eq(number(p+"c"), 200)
			eq(must(db.IncrBy(ctx, p+"c", 10)), 210)
			eq(must(db.Decr(ctx, p+"c")), 209)
			must(db.Set(ctx, p+"word", "x"))
			_, err := db.Incr(ctx, p+"word")
			fails(err)
		}},
		{"hashes", func() {
			h := p + "h"
			must(db.HMSet(ctx, h, map[string]any{"name": "Asha", "age": 30}))
			eq(must(db.HGet(ctx, h, "name")), "Asha")
			eq(must(db.HIncrBy(ctx, h, "age", 1)), 31)
			eq(len(must(db.HGetAll(ctx, h))), 2)
			eq(must(db.HDel(ctx, h, "age")), true)
			eq(must(db.HExists(ctx, h, "age")), false)
			eq(must(db.HMGet(ctx, h, "name", "no")), []any{"Asha", nil})
		}},
		{"lists", func() {
			l := p + "l"
			eq(must(db.RPush(ctx, l, "b", "c")), 2)
			must(db.LPush(ctx, l, "a"))
			eq(must(db.LRange(ctx, l, 0, -1)), []any{"a", "b", "c"})
			eq(must(db.LPop(ctx, l)), "a")
			eq(must(db.RPop(ctx, l)), "c")
			eq(must(db.LLen(ctx, l)), 1)
		}},
		{"sets", func() {
			s := p + "set"
			eq(must(db.SAdd(ctx, s, "a", "b", "a")), 2)
			eq(must(db.SIsMember(ctx, s, "a")), true)
			eq(must(db.SRem(ctx, s, "a")), 1)
			eq(must(db.SMembers(ctx, s)), []any{"b"})
			eq(must(db.SCard(ctx, s)), 1)
		}},
		{"zsets", func() {
			z := p + "z"
			for m, s := range map[string]float64{"asha": 10, "ravi": 30, "mina": 20} {
				ok(db.ZSet(ctx, z, m, s))
			}
			eq(must(db.ZRevRangeWithScores(ctx, z, 0, 1)), []ssdb.ScoredMember{{Member: "ravi", Score: 30}, {Member: "mina", Score: 20}})
			eq(must(db.ZIncrBy(ctx, z, "asha", 25)), 35)
			eq(must(db.ZRevRank(ctx, z, "asha")), 0)
			eq(must(db.ZCount(ctx, z, "20", "30")), 2)
			eq(must(db.ZRemRangeByScore(ctx, z, "0", "20")), 1)
			eq(must(db.ZCard(ctx, z)), 2)
		}},
		{"json_docs", func() {
			j := p + "j"
			ok(db.JSONSet(ctx, j, "$", map[string]any{"user": map[string]any{"name": "Asha", "x": 1}}))
			ok(db.JSONSet(ctx, j, "$.user.name", "Ravi"))
			eq(must(db.JSONGet(ctx, j, "$.user.name")), "Ravi")
			eq(must(db.JSONDel(ctx, j, "$.user.x")), true)
			eq(must(db.JSONGet(ctx, j, "$")), map[string]any{"user": map[string]any{"name": "Ravi"}})
		}},
		{"streams", func() {
			x := p + "x"
			a := must(db.XAdd(ctx, x, "*", map[string]any{"n": 1}))
			b := must(db.XAdd(ctx, x, "*", map[string]any{"n": 2}))
			eq(len(must(db.XRange(ctx, x, "-", "+", 10))), 2)
			after := must(db.XRead(ctx, map[string]string{x: a}, 10))[x]
			eq(len(after), 1)
			eq(after[0].ID, b)
			_, err := db.XAdd(ctx, x, "1-1", map[string]any{"n": 0})
			fails(err)
		}},
		{"events", func() {
			topic, since := db.Topic(p+"orders"), time.Now().Add(-5*time.Second)
			var mu sync.Mutex
			got := map[string]int{}
			var workers []*ssdb.Worker
			for _, g := range []string{"mail", "bill"} {
				must(topic.Group(g).Create(ctx, "0-0"))
				workers = append(workers, topic.Group(g).Consume(ctx, func(context.Context, ssdb.StreamEntry) error { mu.Lock(); got[g]++; mu.Unlock(); return nil }, "c", 200*time.Millisecond, nil))
			}
			for i := range 3 {
				must(topic.Publish(ctx, map[string]any{"id": i}))
			}
			until(func() bool { mu.Lock(); defer mu.Unlock(); return got["mail"] == 3 && got["bill"] == 3 }, 8*time.Second)
			for _, w := range workers {
				w.Stop()
			}
			eq(must(topic.Group("mail").Pending(ctx)), 0)
			eq(len(must(topic.Replay(ctx, since, 10))), 3)
		}},
		{"pubsub", func() {
			eq(string(must(db.Request(ctx, "ping", []byte("go"), 5*time.Second))), "pong go")
			eq(must(db.Publish(ctx, "ping", []byte("hi"))), 1)
			eq(must(db.Publish(ctx, p+"nobody", []byte("hi"))), 0)
		}},
		{"queue_work", func() {
			q := db.Queue(p + "work")
			var mu sync.Mutex
			seen := map[string]int{}
			w := q.Process(ctx, func(_ context.Context, job ssdb.Job) (any, error) { mu.Lock(); seen[job.ID]++; mu.Unlock(); return "done", nil }, ssdb.ProcessOptions{Concurrency: 4, Block: 200 * time.Millisecond})
			id := ""
			for i := range 40 {
				id = must(q.Add(ctx, i, ssdb.QueueAddOptions{}))
			}
			until(func() bool { return must(q.Counts(ctx)).Completed == 40 }, 20*time.Second)
			w.Stop()
			eq(len(seen), 40)
			for _, n := range seen {
				eq(n, 1)
			}
			eq(must(q.Get(ctx, id)).Result, "done")
		}},
		{"queue_rules", func() {
			r := db.Queue(p + "retry")
			id := must(r.Add(ctx, "x", ssdb.QueueAddOptions{Attempts: 2}))
			for _, want := range []string{"waiting", "dead"} {
				must(r.Reserve(ctx, "w", 1, 30*time.Second, 0))
				eq(must(r.Fail(ctx, id, "boom")), want)
			}
			eq(must(r.Get(ctx, id)).Error, "boom")
			eq(must(r.Retry(ctx, id)), true)
			q := db.Queue(p + "jobs")
			must(q.Add(ctx, "low", ssdb.QueueAddOptions{Priority: 9}))
			must(q.Add(ctx, "high", ssdb.QueueAddOptions{Priority: 1}))
			must(q.Add(ctx, "later", ssdb.QueueAddOptions{Delay: 400}))
			take := func() (out []string) {
				for _, j := range must(q.Reserve(ctx, "w", 9, 30*time.Second, 0)) {
					out = append(out, fmt.Sprint(j.Data))
				}
				return
			}
			eq(take(), []string{"high", "low"})
			time.Sleep(600 * time.Millisecond)
			ok(q.Pause(ctx))
			eq(len(take()), 0)
			ok(q.Resume(ctx))
			eq(take(), []string{"later"})
		}},
		{"locks", func() {
			a, b := db.Lock(p+"lock", ssdb.LockOptions{TTL: 300 * time.Millisecond}), db.Lock(p+"lock", ssdb.LockOptions{TTL: 5 * time.Second})
			first := must(a.Acquire(ctx, 0))
			if must(b.Acquire(ctx, 0)) != nil {
				panic("two holders")
			}
			second := must(b.Acquire(ctx, 3*time.Second))
			if second == nil || second.Token <= first.Token {
				panic("no newer token")
			}
			eq(must(a.Valid(ctx, first.Token)), false)
			eq(must(b.Release(ctx)), true)
			held := 0
			for range 3 {
				if must(db.Lock(p+"sem", ssdb.LockOptions{TTL: 3 * time.Second, Limit: 2}).Acquire(ctx, 0)) != nil {
					held++
				}
			}
			eq(held, 2)
			ok(db.WithLock(ctx, p+"wl", time.Second, ssdb.LockOptions{}, func(context.Context, ssdb.Lease) error {
				if must(db.Lock(p+"wl", ssdb.LockOptions{}).Acquire(ctx, 0)) != nil {
					panic("two holders")
				}
				return nil
			}))
		}},
		{"leader", func() {
			a := db.ElectLeader(ctx, p+"lead", "a", 600*time.Millisecond)
			until(a.IsLeader, 8*time.Second)
			b := db.ElectLeader(ctx, p+"lead", "b", 600*time.Millisecond)
			time.Sleep(400 * time.Millisecond)
			eq(b.IsLeader(), false)
			ok(a.Stop(ctx))
			until(b.IsLeader, 8*time.Second)
			ok(b.Stop(ctx))
		}},
		{"transactions", func() {
			s, n := p+"stock", p+"sold"
			must(db.Set(ctx, s, 1))
			var wait sync.WaitGroup
			wins := make([]bool, 4)
			for i := range wins {
				wait.Add(1)
				go func() {
					defer wait.Done()
					r, _ := db.Atomic(ctx, []ssdb.Check{ssdb.CheckEquals(s, 1)}, ssdb.SetOp(s, 0), ssdb.IncrOp(n, 1))
					wins[i] = r.OK
				}()
			}
			wait.Wait()
			sort.Slice(wins, func(i, j int) bool { return wins[i] && !wins[j] })
			eq(wins, []bool{true, false, false, false})
			eq(number(n), 1)
			eq(must(db.Cas(ctx, s, 0, 5)), true)
			eq(must(db.Cas(ctx, s, 0, 6)), false)
		}},
		{"rate_limit", func() {
			var got []bool
			for range 5 {
				got = append(got, must(db.RateLimit(ctx, p+"rl", ssdb.RateLimitOptions{Limit: 3, Period: time.Minute})).Allowed)
			}
			eq(got, []bool{true, true, true, false, false})
		}},
		{"places", func() {
			g := p + "g"
			eq(must(db.GeoAdd(ctx, g, ssdb.GeoMember{Longitude: 77.59, Latitude: 12.97, Member: "blr"}, ssdb.GeoMember{Longitude: 72.87, Latitude: 19.07, Member: "bom"})), 2)
			if km := must(db.GeoDist(ctx, g, "blr", "bom", "km")); km < 830 || km > 860 {
				panic(km)
			}
			eq(must(db.GeoSearch(ctx, g, 77.6, 13, 50, "km")), []string{"blr"})
		}},
		{"bits", func() {
			must(db.SetBit(ctx, p+"b", 7, 1))
			must(db.SetBit(ctx, p+"b", 100, 1))
			eq(must(db.BitCount(ctx, p+"b")), 2)
			must(db.PFAdd(ctx, p+"u1", "a", "b"))
			must(db.PFAdd(ctx, p+"u2", "b", "c"))
			eq(must(db.PFCount(ctx, p+"u1", p+"u2")), 3)
		}},
		{"big", func() {
			must(db.Set(ctx, p+"big", strings.Repeat("x", 1<<20)))
			eq(len(must(ssdb.GetAs[string](ctx, db, p+"big"))), 1<<20)
			must(db.Del(ctx, p+"big"))
		}},
		{"safety", func() {
			_, err := ssdb.Connect(ctx, strings.Replace(address, key[:9], "ssdb_0000", 1), ssdb.WithTransport(mode))
			eq(errors.Is(err, ssdb.ErrAuthentication), true)
			missing("node-" + transport + ":kept")
		}},
	}
	failed := 0
	for _, t := range tests {
		func() {
			defer func() {
				if problem := recover(); problem != nil {
					failed++
					fmt.Println("FAIL", t.name, "--", problem)
				}
			}()
			t.run()
			fmt.Println("PASS", t.name)
		}()
	}
	must(db.Set(ctx, p+"kept", map[string]any{"from": "go"}))
	fmt.Printf("%d/%d\n", len(tests)-failed, len(tests))
	if failed > 0 {
		os.Exit(1)
	}
}
