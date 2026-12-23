// Command benchload measures one workload against a running SSDiskDB engine:
// a closed loop, one request in flight per connection, every reply checked.
// It prints one JSON line. benchmarks/load/run.py runs the whole matrix.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math/rand/v2"
	"os"
	"slices"
	"sync"
	"time"
)

// client is one connection. Each method returns an error for a wrong reply.
type client interface {
	get(key string) (value string, found bool, err error)
	set(key, value string) error
	mget(keys []string) ([]string, error)
	mset(keys, values []string) error
	close()
}

type settings struct {
	protocol, address, id, key string
	keys, hot, size            int
	rate                       float64
	random                     bool
}

func keyOf(i int) string { return fmt.Sprintf("bench:%08d", i) }

// valueOf is the only value a key ever has, so any read can be checked.
func (s settings) valueOf(i int) string {
	value := fmt.Sprintf("value-%d-", i)
	if s.random {
		letters := "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
		random := rand.New(rand.NewPCG(2, uint64(i)))
		filled := append(make([]byte, 0, s.size), value...)
		for len(filled) < s.size {
			filled = append(filled, letters[random.IntN(len(letters))])
		}
		return string(filled[:s.size])
	}
	for len(value) < s.size {
		value += "abcdefghijklmnopqrstuvwxyz"
	}
	return value[:s.size]
}

func (s settings) connect() (client, error) {
	if s.protocol == "resp" {
		return newRESP(s)
	}
	return newGRPC(s)
}

func (s settings) seed() error {
	c, err := s.connect()
	if err != nil {
		return err
	}
	defer c.close()
	const page = 100
	for start := 0; start < s.keys; start += page {
		var keys, values []string
		for i := start; i < min(start+page, s.keys); i++ {
			keys = append(keys, keyOf(i))
			values = append(values, s.valueOf(i))
		}
		if err := c.mset(keys, values); err != nil {
			return err
		}
	}
	return nil
}

func (s settings) read(c client, i int) error {
	value, found, err := c.get(keyOf(i))
	if err == nil && (!found || value != s.valueOf(i)) {
		err = fmt.Errorf("wrong value for %s", keyOf(i))
	}
	return err
}

// step runs one operation of the workload.
func (s settings) step(c client, workload string, random *rand.Rand) error {
	switch workload {
	case "get-hot":
		return s.read(c, random.IntN(s.hot))
	case "get-any":
		return s.read(c, random.IntN(s.keys))
	case "get-missing":
		_, found, err := c.get(fmt.Sprintf("bench:%08d:none", random.IntN(s.keys)))
		if err == nil && found {
			err = fmt.Errorf("a missing key was found")
		}
		return err
	case "set":
		i := random.IntN(s.keys)
		return c.set(keyOf(i), s.valueOf(i))
	case "mget-10":
		keys := make([]string, 10)
		want := make([]string, 10)
		for n := range keys {
			i := random.IntN(s.hot)
			keys[n], want[n] = keyOf(i), s.valueOf(i)
		}
		values, err := c.mget(keys)
		if err == nil && !slices.Equal(values, want) {
			err = fmt.Errorf("wrong MGET reply")
		}
		return err
	case "mix": // 80% GET of any key, 20% SET
		i := random.IntN(s.keys)
		if random.IntN(5) == 0 {
			return c.set(keyOf(i), s.valueOf(i))
		}
		return s.read(c, i)
	}
	return fmt.Errorf("unknown workload %q", workload)
}

type result struct {
	Protocol    string  `json:"protocol"`
	Workload    string  `json:"workload"`
	Connections int     `json:"connections"`
	Ops         int     `json:"ops"`
	AllOps      int     `json:"allOps"` // with the warm-up
	Seconds     float64 `json:"seconds"`
	PerSecond   float64 `json:"perSecond"`
	P50         float64 `json:"p50Ms"`
	P95         float64 `json:"p95Ms"`
	P99         float64 `json:"p99Ms"`
	Max         float64 `json:"maxMs"`
}

func (s settings) measure(workload string, connections int, warmup, duration time.Duration) (result, error) {
	clients := make([]client, connections)
	for i := range clients {
		c, err := s.connect()
		if err != nil {
			return result{}, err
		}
		defer c.close()
		clients[i] = c
	}
	var group sync.WaitGroup
	latencies := make([][]time.Duration, connections)
	warm := make([]int, connections)
	failures := make([]error, connections)
	begin := clock() + warmup
	end := begin + duration
	for i, c := range clients {
		group.Add(1)
		go func() {
			defer group.Done()
			random := rand.New(rand.NewPCG(1, uint64(i)))
			// With a rate, every connection has its own evenly spaced turns.
			every := time.Duration(0)
			if s.rate > 0 {
				every = time.Duration(float64(connections) / s.rate * float64(time.Second))
			}
			turn := begin - warmup + every*time.Duration(i)/time.Duration(connections)
			for {
				if every > 0 {
					time.Sleep(turn - clock())
					turn = max(turn+every, clock())
				}
				start := clock()
				if start > end {
					return
				}
				if err := s.step(c, workload, random); err != nil {
					failures[i] = err
					return
				}
				if start < begin {
					warm[i]++
				} else {
					latencies[i] = append(latencies[i], clock()-start)
				}
			}
		}()
	}
	group.Wait()
	for _, err := range failures {
		if err != nil {
			return result{}, err
		}
	}
	seconds := (clock() - begin).Seconds()
	all := slices.Concat(latencies...)
	if len(all) == 0 {
		return result{}, fmt.Errorf("no operation finished in time")
	}
	slices.Sort(all)
	at := func(q float64) float64 {
		return float64(all[min(int(q*float64(len(all))), len(all)-1)].Microseconds()) / 1000
	}
	total := len(all)
	for _, n := range warm {
		total += n
	}
	return result{
		Protocol: s.protocol, Workload: workload, Connections: connections,
		Ops: len(all), AllOps: total, Seconds: seconds, PerSecond: float64(len(all)) / seconds,
		P50: at(.5), P95: at(.95), P99: at(.99), Max: at(1),
	}, nil
}

func main() {
	var s settings
	flag.StringVar(&s.protocol, "protocol", "grpc", "grpc or resp")
	flag.StringVar(&s.address, "address", "", "host:port of that protocol")
	flag.StringVar(&s.id, "id", "benchmark-client", "server ID")
	flag.IntVar(&s.keys, "keys", 100000, "keys in the data set")
	flag.IntVar(&s.hot, "hot", 1000, "keys the hot workloads read")
	flag.Float64Var(&s.rate, "rate", 0, "operations per second over all connections (0: as fast as possible)")
	flag.IntVar(&s.size, "size", 100, "value size in bytes")
	flag.BoolVar(&s.random, "random", false, "values that do not compress")
	workload := flag.String("workload", "get-hot", "seed, get-hot, get-any, get-missing, set, mget-10 or mix")
	connections := flag.Int("connections", 1, "connections, one request in flight on each")
	warmup := flag.Duration("warmup", 500*time.Millisecond, "time before measuring")
	duration := flag.Duration("duration", 2*time.Second, "measured time")
	flag.Parse()
	s.key = os.Getenv("SSDB_BENCH_KEY")

	fail := func(err error) {
		if err != nil {
			fmt.Fprintln(os.Stderr, "benchload:", err)
			os.Exit(1)
		}
	}
	if *workload == "seed" {
		fail(s.seed())
		return
	}
	r, err := s.measure(*workload, *connections, *warmup, *duration)
	fail(err)
	fail(json.NewEncoder(os.Stdout).Encode(r))
}
