package server

import "math"

type sample struct {
	CacheHits, CacheMisses float64
	Performance            struct {
		At      int64 `json:"sampledAtMs"`
		Process struct {
			ID     int64    `json:"processId"`
			CPU    *float64 `json:"cpuTimeMs"`
			RAM    *float64 `json:"residentBytes"`
			Read   *float64 `json:"ioReadBytes"`
			Write  *float64 `json:"ioWriteBytes"`
			IOKind string
		}
		Histogram struct{ UpperBoundsMs, Counts []float64 } `json:"latencyHistogram"`
	}
}

func delta(first, last *float64, scale float64) any {
	if first == nil || last == nil || *last < *first {
		return nil
	}
	return (*last - *first) * scale
}
func interval(prev *sample, cur sample) map[string]any {
	p := cur.Performance
	values := map[string]any{"residentBytes": p.Process.RAM, "ioKind": p.Process.IOKind}
	if prev == nil || prev.Performance.Process.ID != p.Process.ID || p.At <= prev.Performance.At {
		return values
	}
	ms := float64(p.At - prev.Performance.At)
	before := prev.Performance.Process
	values["cpuPercent"] = delta(before.CPU, p.Process.CPU, 100/ms)
	values["ioReadBytesPerSecond"] = delta(before.Read, p.Process.Read, 1000/ms)
	values["ioWriteBytesPerSecond"] = delta(before.Write, p.Process.Write, 1000/ms)
	hits, miss := cur.CacheHits-prev.CacheHits, cur.CacheMisses-prev.CacheMisses
	if hits >= 0 && miss >= 0 && hits+miss > 0 {
		values["cacheHitPercent"] = 100 * hits / (hits + miss)
	}
	old, h := prev.Performance.Histogram, p.Histogram
	if len(old.Counts) != len(h.Counts) || len(h.Counts) != len(h.UpperBoundsMs) || len(old.UpperBoundsMs) != len(h.Counts) || len(h.Counts) == 0 {
		return values
	}
	total := 0.0
	for i, count := range h.Counts {
		if count < old.Counts[i] || h.UpperBoundsMs[i] != old.UpperBoundsMs[i] {
			return values
		}
		total += count - old.Counts[i]
	}
	values["operationsPerSecond"] = 1000 * total / ms
	if total > 0 {
		for key, q := range map[string]float64{"p50Ms": 0.5, "p95Ms": 0.95, "p99Ms": 0.99} {
			sum := 0.0
			for i, n := range h.Counts {
				sum += n - old.Counts[i]
				if sum >= math.Ceil(total*q) {
					values[key] = h.UpperBoundsMs[i]
					break
				}
			}
		}
	}
	return values
}
