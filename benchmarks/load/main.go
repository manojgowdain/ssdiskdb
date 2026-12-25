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

// bigCount is the number of 1 KiB records in the large folder (-big).
var bigCount int

type client struct {
	get   func(context.Context, string) (any, error)
	set   func(context.Context, string, string) error
	mget  func(context.Context, ...string) ([]any, error)
	ttl   func(context.Context, string, string) error
	mset  func(context.Context, []string, []string) error
	scan  func(context.Context) (int, error)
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
			ttl: func(ctx context.Context, key, value string) error {
				ok, err := c.Set(ctx, key, value, sdk.TTL(time.Hour))
				if err == nil && !ok {
					return errors.New("SET with a TTL was not applied")
				}
				return err
			},
			mset: func(ctx context.Context, keys, values []string) error {
				entries := make(map[string]any, len(keys))
				for i, k := range keys {
					entries[k] = values[i]
				}
				_, err := c.MSet(ctx, entries)
				return err
			},
			scan: func(ctx context.Context) (int, error) {
				page, err := c.Scan(ctx, sdk.ScanOptions{Prefix: "hot:", Limit: 100})
				for i, e := range page.Entries {
					if e.Key != key(i) || e.Value != value(e.Key) {
						return 0, fmt.Errorf("SCAN gave a wrong entry %s", e.Key)
					}
				}
				return len(page.Entries), err
			},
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
		mget: func(ctx context.Context, keys ...string) ([]any, error) { return c.MGet(ctx, keys...).Result() },
		ttl: func(ctx context.Context, key, value string) error {
			return c.Set(ctx, key, value, time.Hour).Err()
		},
		mset: func(ctx context.Context, keys, values []string) error {
			pairs := make([]any, 0, 2*len(keys))
			for i, k := range keys {
				pairs = append(pairs, k, values[i])
			}
			return c.MSet(ctx, pairs...).Err()
		},
		// Keys only: Redis has no command for a page of keys with their values.
		scan: func(ctx context.Context) (int, error) {
			keys, _, err := c.Scan(ctx, 0, "", 100).Result()
			return len(keys), err
		},
		close: c.Close,
	}, nil
}

func value(key string) string { return key + strings.Repeat("v", 64-len(key)) }

// bigKey and bigValue make 1 KiB that compresses about as badly as real data.
func bigKey(i int) string { return fmt.Sprintf("big:%07d", i%bigCount) }
func bigValue(name string) string {
	state := uint64(14695981039346656037)
	for _, b := range []byte(name) {
		state = (state ^ uint64(b)) * 1099511628211
	}
	const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	out := make([]byte, 1024)
	for i := range out {
		if i%8 == 0 {
			state ^= state << 13
			state ^= state >> 7
			state ^= state << 17
		}
		out[i] = letters[state>>(i%8*8)&63]
	}
	return string(out)
}

func key(i int) string { return fmt.Sprintf("hot:%04d", i%keyCount) }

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
	case "random":
		name = bigKey(int((uint64(i)*1_000_003 + uint64(worker)*7_368_787 + 1) * 2_654_435_761 >> 7 & (1<<40 - 1)))
		return checkedGet(ctx, c, name, bigValue(name))
	case "ttlset":
		name = fmt.Sprintf("expires:%02d", worker)
		return c.ttl(ctx, name, value(name))
	case "mset10", "mset100":
		keys := make([]string, 10)
		if op == "mset100" {
			keys = make([]string, 100)
		}
		values := make([]string, len(keys))
		for j := range keys {
			keys[j] = fmt.Sprintf("many:%02d:%02d", worker, j)
			values[j] = value(keys[j])
		}
		return c.mset(ctx, keys, values)
	case "scan100":
		count, err := c.scan(ctx)
		if err == nil && count != 100 {
			err = fmt.Errorf("SCAN gave %d entries, expected 100", count)
		}
		return err
	case "mget10", "mget100":
		keys := make([]string, 10)
		if op == "mget100" {
			keys = make([]string, 100)
		}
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
				begin := clock()
				if err := operation(ctx, c, op, worker, i); err != nil {
					result.err = err
					break
				}
				result.latencies = append(result.latencies, float64((clock()-begin).Nanoseconds())/1e6)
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
	op := flag.String("op", "hot", "hot, random, miss, set, ttlset, mget10, mget100, mset10, mset100, scan100, mix")
	connections := flag.Int("clients", 1, "persistent connections")
	duration := flag.Duration("duration", 2*time.Second, "measurement duration")
	seed := flag.Bool("seed", false, "seed hot keys and exit")
	flag.IntVar(&bigCount, "big", 0, "1 KiB records in the large folder; -seed writes them, random reads them")
	flag.Parse()
	if (*transport != "grpc" && *transport != "resp") || *connections < 1 || *duration <= 0 {
		return errors.New("invalid configuration")
	}
	if *op == "random" && bigCount < 1 {
		return errors.New("random needs -big")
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
		for first := 0; first < bigCount; first += 100 {
			var keys, values []string
			for i := first; i < min(first+100, bigCount); i++ {
				keys = append(keys, bigKey(i))
				values = append(values, bigValue(bigKey(i)))
			}
			if err := clients[0].mset(ctx, keys, values); err != nil {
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
	written := map[string]string{"set": "write:%02d", "mix": "write:%02d", "ttlset": "expires:%02d", "mset10": "many:%02d:09", "mset100": "many:%02d:99"}
	if pattern := written[*op]; pattern != "" {
		for worker, c := range clients {
			name := fmt.Sprintf(pattern, worker)
			if err := checkedGet(ctx, c, name, value(name)); err != nil {
				return err
			}
		}
	}
	sort.Float64s(latencies)
	percentile := func(p float64) float64 { return latencies[int(math.Ceil(p*float64(len(latencies))))-1] }
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"requests": len(latencies), "seconds": elapsed.Seconds(), "opsPerSecond": float64(len(latencies)) / elapsed.Seconds(), "p50Ms": percentile(.50), "p95Ms": percentile(.95), "p99Ms": percentile(.99)})
}
