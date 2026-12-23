// Command load measures checked, closed-loop SSDiskDB requests on persistent connections.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"math"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	sdk "github.com/manojgowdain/ssdiskdb-go"
	"github.com/redis/go-redis/v9"
)

const keyCount = 1024

type client struct {
	get   func(context.Context, string) (any, error)
	set   func(context.Context, string, string) error
	mget  func(context.Context, ...string) ([]any, error)
	close func() error
}

func connect(ctx context.Context, transport, uri string) (client, error) {
	if transport == "grpc" {
		c, err := sdk.Connect(ctx, uri)
		if err != nil {
			return client{}, err
		}
		return client{
			get: func(ctx context.Context, key string) (any, error) {
				result, err := c.Get(ctx, key)
				if errors.Is(err, sdk.ErrNotFound) {
					return nil, nil
				}
				return result, err
			},
			set: func(ctx context.Context, key, value string) error {
				ok, err := c.Set(ctx, key, value)
				if err == nil && !ok {
					return errors.New("SET was not applied")
				}
				return err
			}, mget: c.MGet, close: c.Close,
		}, nil
	}
	options, err := redis.ParseURL(uri)
	if err != nil {
		return client{}, err
	}
	options.Protocol = 2
	options.PoolSize = 1
	options.MaxRetries = -1
	c := redis.NewClient(options)
	if err := c.Ping(ctx).Err(); err != nil {
		c.Close()
		return client{}, err
	}
	return client{
		get: func(ctx context.Context, key string) (any, error) {
			value, err := c.Get(ctx, key).Result()
			if errors.Is(err, redis.Nil) {
				return nil, nil
			}
			return value, err
		},
		set: func(ctx context.Context, key, value string) error {
			answer, err := c.Set(ctx, key, value, 0).Result()
			if err == nil && answer != "OK" {
				return errors.New("SET did not return OK")
			}
			return err
		},
		mget:  func(ctx context.Context, keys ...string) ([]any, error) { return c.MGet(ctx, keys...).Result() },
		close: c.Close,
	}, nil
}

func value(key string) string { return key + strings.Repeat("v", 64-len(key)) }
func key(i int) string        { return fmt.Sprintf("hot:%04d", i%keyCount) }

func checkedGet(ctx context.Context, c client, name string, expected any) error {
	result, err := c.get(ctx, name)
	if err != nil {
		return err
	}
	if result != expected {
		return fmt.Errorf("GET %s gave %v, expected %v", name, result, expected)
	}
	return nil
}

func operation(ctx context.Context, c client, op string, worker, i int) error {
	if op == "mix" {
		switch i % 10 {
		case 0:
			op = "miss"
		case 1, 2:
			op = "set"
		case 3:
			op = "mget10"
		default:
			op = "hot"
		}
	}
	name := key(i + worker*17)
	switch op {
	case "hot":
		return checkedGet(ctx, c, name, value(name))
	case "miss":
		return checkedGet(ctx, c, "missing:"+name, nil)
	case "set":
		name = fmt.Sprintf("write:%02d", worker)
		return c.set(ctx, name, value(name))
	case "mget10":
		keys := make([]string, 10)
		for j := range keys {
			keys[j] = key(i + j + worker*17)
		}
		results, err := c.mget(ctx, keys...)
		if err != nil {
			return err
		}
		if len(results) != len(keys) {
			return fmt.Errorf("MGET returned %d values", len(results))
		}
		for j, v := range results {
			if v != value(keys[j]) {
				return fmt.Errorf("MGET mismatch for %s", keys[j])
			}
		}
		return nil
	}
	return fmt.Errorf("unknown operation %q", op)
}

type workerResult struct {
	latencies []float64
	err       error
}

func runWindow(ctx context.Context, clients []client, op string, duration time.Duration) ([]float64, time.Duration, error) {
	start := make(chan struct{})
	results := make(chan workerResult, len(clients))
	var ready sync.WaitGroup
	ready.Add(len(clients))
	var deadline time.Time
	for worker, c := range clients {
		go func() {
			ready.Done()
			<-start
			result := workerResult{}
			for i := 0; time.Now().Before(deadline); i++ {
				begin := time.Now()
				if err := operation(ctx, c, op, worker, i); err != nil {
					result.err = err
					break
				}
				result.latencies = append(result.latencies, float64(time.Since(begin).Nanoseconds())/1e6)
			}
			results <- result
		}()
	}
	ready.Wait()
	begin := time.Now()
	deadline = begin.Add(duration)
	close(start)
	var all []float64
	var failures error
	for range clients {
		r := <-results
		all = append(all, r.latencies...)
		failures = errors.Join(failures, r.err)
	}
	return all, time.Since(begin), failures
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run() error {
	transport := flag.String("transport", "grpc", "grpc or resp")
	op := flag.String("op", "hot", "hot, miss, set, mget10, mix")
	connections := flag.Int("clients", 1, "persistent connections")
	duration := flag.Duration("duration", 2*time.Second, "measurement duration")
	seed := flag.Bool("seed", false, "seed hot keys and exit")
	flag.Parse()
	if (*transport != "grpc" && *transport != "resp") || *connections < 1 || *duration <= 0 {
		return errors.New("invalid configuration")
	}
	uri := os.Getenv("SSDB_BENCH_URL")
	ctx := context.Background()
	clients := make([]client, 0, *connections)
	defer func() {
		for _, c := range clients {
			_ = c.close()
		}
	}()
	for range *connections {
		c, err := connect(ctx, *transport, uri)
		if err != nil {
			return err
		}
		clients = append(clients, c)
	}
	if *seed {
		for i := range keyCount {
			name := key(i)
			if err := clients[0].set(ctx, name, value(name)); err != nil {
				return err
			}
		}
		for i := range keyCount {
			name := key(i)
			if err := checkedGet(ctx, clients[0], name, value(name)); err != nil {
				return err
			}
		}
		return nil
	}
	if _, _, err := runWindow(ctx, clients, *op, 200*time.Millisecond); err != nil {
		return err
	}
	fmt.Println("ready")
	// The runner samples the engine before and after this measured window.
	if _, err := bufio.NewReader(os.Stdin).ReadString('\n'); err != nil {
		return err
	}
	latencies, elapsed, err := runWindow(ctx, clients, *op, *duration)
	if err != nil {
		return err
	}
	if len(latencies) == 0 {
		return errors.New("no completed requests")
	}
	if *op == "set" || *op == "mix" {
		for worker, c := range clients {
			name := fmt.Sprintf("write:%02d", worker)
			if err := checkedGet(ctx, c, name, value(name)); err != nil {
				return err
			}
		}
	}
	sort.Float64s(latencies)
	percentile := func(p float64) float64 { return latencies[int(math.Ceil(p*float64(len(latencies))))-1] }
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"requests": len(latencies), "seconds": elapsed.Seconds(), "opsPerSecond": float64(len(latencies)) / elapsed.Seconds(), "p50Ms": percentile(.50), "p95Ms": percentile(.95), "p99Ms": percentile(.99)})
}
