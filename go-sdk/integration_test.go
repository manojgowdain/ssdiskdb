package ssdiskdb

import (
	"context"
	"errors"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// connectForTest connects to the server at SSDISKDB_TEST_URL, over the transport
// in SSDISKDB_TEST_TRANSPORT if that is set, and deletes everything in that
// URL's namespace.
func connectForTest(t *testing.T) (context.Context, *Client) {
	t.Helper()
	url := os.Getenv("SSDISKDB_TEST_URL")
	if url == "" {
		t.Skip("SSDISKDB_TEST_URL is not set")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	t.Cleanup(cancel)
	db, err := Connect(ctx, url, WithTransport(Transport(os.Getenv("SSDISKDB_TEST_TRANSPORT"))))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if err := db.Flush(ctx); err != nil {
		t.Fatal(err)
	}
	return ctx, db
}

// expect fails the test unless a call returned want and no error.
func expect(t *testing.T, want any) func(any, error) {
	t.Helper()
	return func(got any, err error) {
		t.Helper()
		if err != nil {
			t.Errorf("got error %v, want %#v", err, want)
		} else if !reflect.DeepEqual(got, want) {
			t.Errorf("got %#v, want %#v", got, want)
		}
	}
}

func TestIntegrationValues(t *testing.T) {
	ctx, db := connectForTest(t)
	values := []any{
		nil, true, 42.0, -1.5, "", "héllo 🚀", []byte{0, 1, 255}, []any{}, map[string]any{"a": []any{1.0, nil}},
		map[string]any{"$ssdb": "undefined"}, strings.Repeat("漢", 300_000),
	}
	for _, value := range values {
		expect(t, true)(db.Set(ctx, "k", value))
		expect(t, value)(db.Get(ctx, "k"))
	}
	type user struct{ Name string }
	expect(t, true)(db.Set(ctx, "user", user{"Asha"}))
	expect(t, user{"Asha"})(GetAs[user](ctx, db, "user"))
	if _, err := db.Get(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("got %v, want ErrNotFound", err)
	}
}

func TestIntegrationKeys(t *testing.T) {
	ctx, db := connectForTest(t)
	expect(t, true)(db.Set(ctx, "k", 1, TTL(time.Minute), IfNotExists()))
	expect(t, false)(db.Set(ctx, "k", 2, IfNotExists()))
	if left, err := db.TTL(ctx, "k"); err != nil || left <= 0 || left > time.Minute {
		t.Errorf("TTL: %v, %v", left, err)
	}
	expect(t, true)(db.Persist(ctx, "k"))
	expect(t, NoExpiry)(db.TTL(ctx, "k"))
	expect(t, true)(db.ExpireAt(ctx, "k", time.Now().Add(time.Hour)))
	expect(t, true)(db.RenameNX(ctx, "k", "n"))
	var operation *OperationError
	if err := db.Rename(ctx, "missing", "x"); !errors.As(err, &operation) || operation.Status != 400 {
		t.Errorf("Rename of a missing key: %v", err)
	}
	expect(t, int64(2))(db.MSet(ctx, map[string]any{"a": 1, "b": 2}))
	expect(t, []any{1.0, nil})(db.MGet(ctx, "a", "missing"))
	expect(t, int64(2))(db.Batch(ctx, SetOp("c", 3), DeleteOp("a")))
	expect(t, int64(3))(db.DBSize(ctx))
	seen := map[string]bool{}
	it := db.ScanIter(ScanKeysOptions{Count: 1})
	for it.Next(ctx) {
		seen[it.Key()] = true
	}
	if it.Err() != nil || !reflect.DeepEqual(seen, map[string]bool{"b": true, "c": true, "n": true}) {
		t.Errorf("ScanIter: %v, %v", seen, it.Err())
	}
	expect(t, true)(db.Del(ctx, "n"))
	expect(t, false)(db.Exists(ctx, "n"))
}

func TestIntegrationTypes(t *testing.T) {
	ctx, db := connectForTest(t)

	expect(t, int64(2))(db.HMSet(ctx, "h", map[string]any{"a": 1, "b": []byte("v")}))
	expect(t, map[string]any{"a": 1.0, "b": []byte("v")})(db.HGetAll(ctx, "h"))
	expect(t, int64(4))(db.HIncrBy(ctx, "h", "a", 3))

	for member, score := range map[string]float64{"a": 1, "b": 2.5, "c": 3} {
		if err := db.ZSet(ctx, "z", member, score); err != nil {
			t.Fatal(err)
		}
	}
	expect(t, []string{"a", "b", "c"})(db.ZRange(ctx, "z", 0, -1))
	expect(t, []ScoredMember{{"c", 3}, {"b", 2.5}})(db.ZRevRangeByScoreWithScores(ctx, "z", ScoreRange{Min: "(1"}))
	expect(t, int64(1))(db.ZRank(ctx, "z", "b"))

	expect(t, int64(2))(db.RPush(ctx, "l", "x", 1))
	expect(t, "x")(db.LPop(ctx, "l"))
	expect(t, []any{1.0})(db.LRange(ctx, "l", 0, -1))
	if _, err := db.LPop(ctx, "missing"); !errors.Is(err, ErrNotFound) {
		t.Errorf("LPop of a missing list: %v", err)
	}

	expect(t, int64(2))(db.SAdd(ctx, "s", "x", "y"))
	expect(t, true)(db.SIsMember(ctx, "s", "x"))
	expect(t, int64(0))(db.SetBit(ctx, "bits", 7, 1))
	expect(t, []byte{1})(db.Get(ctx, "bits"))
	expect(t, true)(db.PFAdd(ctx, "p", 1, 2))
	expect(t, int64(2))(db.PFCount(ctx, "p"))
	expect(t, int64(1))(db.GeoAdd(ctx, "g", GeoMember{77.59, 12.97, "bengaluru"}))
	expect(t, []string{"bengaluru"})(db.GeoSearch(ctx, "g", 77.6, 12.9, 50, "km"))

	expect(t, "1-1")(db.XAdd(ctx, "x", "1-1", map[string]any{"n": 1}))
	entries := []StreamEntry{{ID: "1-1", Fields: map[string]any{"n": 1.0}}}
	expect(t, entries)(db.XRange(ctx, "x", "-", "+", 0))
	expect(t, map[string][]StreamEntry{"x": entries})(db.XRead(ctx, map[string]string{"x": "0"}, 0))

	if err := db.JSONSet(ctx, "j", "", map[string]any{"a": map[string]any{"b": 1}}); err != nil {
		t.Fatal(err)
	}
	expect(t, 1.0)(db.JSONGet(ctx, "j", "$.a.b"))
	expect(t, true)(db.JSONDel(ctx, "j", ""))
}

func TestIntegrationConditionalWrites(t *testing.T) {
	ctx, db := connectForTest(t)
	expect(t, true)(db.Cas(ctx, "v", Missing, 1))
	expect(t, false)(db.Cas(ctx, "v", Missing, 2))
	expect(t, true)(db.Cas(ctx, "v", 1, 5))
	expect(t, AtomicResult{OK: true, Results: []any{4.0, 1.0}})(
		db.Atomic(ctx, []Check{CheckEquals("v", 5)}, IncrOp("v", -1), HSetOp("h", "f", "x")))
	expect(t, AtomicResult{Results: []any{}})(
		db.Atomic(ctx, []Check{CheckEquals("v", 5)}, DeleteOp("v")))
}

func TestIntegrationConcurrentUse(t *testing.T) {
	ctx, db := connectForTest(t)
	var group sync.WaitGroup
	for i := 0; i < 16; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			for j := 0; j < 50; j++ {
				if _, err := db.Incr(ctx, "n"); err != nil {
					t.Error(err)
					return
				}
			}
		}()
	}
	group.Wait()
	expect(t, 800.0)(db.Get(ctx, "n"))
}

func TestIntegrationAuthentication(t *testing.T) {
	ctx, _ := connectForTest(t)
	transport := WithTransport(Transport(os.Getenv("SSDISKDB_TEST_TRANSPORT")))
	_, err := Connect(ctx, os.Getenv("SSDISKDB_TEST_URL"), transport, WithAPIKey("wrong-key"))
	if !errors.Is(err, ErrAuthentication) {
		t.Errorf("got %v, want ErrAuthentication", err)
	}
}

func TestIntegrationRateLimit(t *testing.T) {
	ctx, db := connectForTest(t)
	options := RateLimitOptions{Limit: 3, Period: 3 * time.Second}
	var last RateLimitResult
	for i := 0; i < 4; i++ {
		result, err := db.RateLimit(ctx, "rl:go", options)
		if err != nil {
			t.Fatal(err)
		}
		if result.Allowed != (i < 3) {
			t.Fatalf("call %d: allowed %v", i+1, result.Allowed)
		}
		last = result
	}
	if last.RetryAfter <= 0 || last.RetryAfter > time.Second {
		t.Errorf("RetryAfter %v, want (0, 1s]", last.RetryAfter)
	}
	if _, err := db.RateLimit(ctx, "rl:go", RateLimitOptions{Limit: 0, Period: time.Second}); err == nil {
		t.Error("limit 0 was accepted")
	}
}
