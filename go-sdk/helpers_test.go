package ssdiskdb

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestQueueProcess(t *testing.T) {
	ctx, db := connectForTest(t)
	q := db.Queue("go-jobs")
	if _, err := q.Add(ctx, map[string]any{"n": 1}, QueueAddOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := q.Add(ctx, map[string]any{"n": 2, "fail": true}, QueueAddOptions{Attempts: 2}); err != nil {
		t.Fatal(err)
	}
	worker := q.Process(ctx, func(_ context.Context, job Job) (any, error) {
		data := job.Data.(map[string]any)
		if data["fail"] == true {
			return nil, errors.New("boom")
		}
		return map[string]any{"doubled": data["n"].(float64) * 2}, nil
	}, ProcessOptions{Concurrency: 2, Block: 200 * time.Millisecond})
	waitFor(t, "a dead job", func() bool { c, _ := q.Counts(ctx); return c.Dead == 1 })
	worker.Stop()
	done, err := q.List(ctx, "completed", 0, 10)
	if err != nil || len(done) != 1 || done[0].Result.(map[string]any)["doubled"] != 2.0 {
		t.Fatalf("completed = %+v, %v", done, err)
	}
	dead, _ := q.List(ctx, "dead", 0, 10)
	if dead[0].Error != "boom" || dead[0].AttemptsMade != 2 {
		t.Fatalf("dead = %+v", dead[0])
	}
}

func TestTopicConsume(t *testing.T) {
	ctx, db := connectForTest(t)
	topic := db.Topic("go-orders")
	group := topic.Group("billing")
	if created, err := group.Create(ctx, "$"); !created || err != nil {
		t.Fatal(created, err)
	}
	if created, err := group.Create(ctx, "$"); created || err != nil {
		t.Fatal("second create:", created, err)
	}
	var mu sync.Mutex
	var seen []any
	worker := group.Consume(ctx, func(_ context.Context, e StreamEntry) error {
		mu.Lock()
		defer mu.Unlock()
		seen = append(seen, e.Fields["n"])
		return nil
	}, "", 200*time.Millisecond, nil)
	start := time.Now().Add(-time.Second)
	_, _ = topic.Publish(ctx, map[string]any{"n": 1})
	_, _ = topic.Publish(ctx, map[string]any{"n": 2})
	waitFor(t, "two entries", func() bool { mu.Lock(); defer mu.Unlock(); return len(seen) == 2 })
	worker.Stop()
	if pending, _ := group.Pending(ctx); pending != 0 {
		t.Fatal("pending", pending)
	}
	if entries, _ := topic.Replay(ctx, start, 0); len(entries) != 2 {
		t.Fatal("replay", entries)
	}
}

func TestLocksAndElection(t *testing.T) {
	ctx, db := connectForTest(t)
	var mu sync.Mutex
	var order []int64 // token when entering, -1 when leaving
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			err := db.WithLock(ctx, "go-lock", 5*time.Second, LockOptions{TTL: 2 * time.Second}, func(_ context.Context, lease Lease) error {
				mu.Lock()
				order = append(order, lease.Token)
				mu.Unlock()
				time.Sleep(100 * time.Millisecond)
				mu.Lock()
				order = append(order, -1)
				mu.Unlock()
				return nil
			})
			if err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	if len(order) != 4 || order[1] != -1 || order[2] <= order[0] {
		t.Fatalf("order = %v", order)
	}

	one := db.ElectLeader(ctx, "go-leader", "one", 1500*time.Millisecond)
	two := db.ElectLeader(ctx, "go-leader", "two", 1500*time.Millisecond)
	if !one.IsLeader() || two.IsLeader() {
		t.Fatal("one should lead")
	}
	_ = one.Stop(ctx)
	waitFor(t, "two to lead", two.IsLeader)
	_ = two.Stop(ctx)
}

func TestPublishAndRequest(t *testing.T) {
	ctx, db := connectForTest(t)
	if n, err := db.Publish(ctx, "go.nobody", []byte("hi")); n != 0 || err != nil {
		t.Fatal(n, err)
	}
	if _, err := db.Request(ctx, "go.nobody", []byte("ping"), 200*time.Millisecond); err == nil {
		t.Fatal("a request nobody answers must fail")
	}
}
