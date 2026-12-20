package server

import (
	"encoding/json"
	"testing"
)

func TestPerformanceIntervals(t *testing.T) {
	var start sample
	if err := json.Unmarshal([]byte(`{"cacheHits":10,"cacheMisses":4,"performance":{"sampledAtMs":1000,"process":{"processId":3,"cpuTimeMs":10,"ioReadBytes":40},"latencyHistogram":{"upperBoundsMs":[1,2,5],"counts":[3,2,1]}}}`), &start); err != nil {
		t.Fatal(err)
	}
	next := start
	next.Performance.At += 1000
	next.CacheHits += 3
	next.CacheMisses++
	next.Performance.Histogram.Counts = []float64{53, 47, 6}
	cpu := 510.
	next.Performance.Process.CPU = &cpu
	got := interval(&start, next)
	for k, v := range map[string]float64{"operationsPerSecond": 100, "p50Ms": 1, "p95Ms": 2, "p99Ms": 5, "cacheHitPercent": 75, "cpuPercent": 50, "ioReadBytesPerSecond": 0} {
		if got[k] != v {
			t.Errorf("%s=%v want %v", k, got[k], v)
		}
	}
	if got["ioWriteBytesPerSecond"] != nil {
		t.Fatal("missing I/O reported")
	}
	idle := next
	idle.Performance.At++
	if v := interval(&next, idle); v["operationsPerSecond"] != 0.0 || v["p50Ms"] != nil {
		t.Fatal("idle interval", v)
	}
	idle.Performance.Histogram.Counts = []float64{0, 0, 0}
	if v := interval(&next, idle); v["operationsPerSecond"] != nil {
		t.Fatal("counter reset", v)
	}
}
