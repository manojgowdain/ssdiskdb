---
title: "SSDiskDB Performance and Benchmark Results"
description: "Measured SSDiskDB performance on NVMe: embedded reads and writes, cache hits, sorted-set ranges, atomic batches and backup throughput, and how to benchmark."
keywords: ["SSDiskDB performance","LevelDB Node.js benchmark","sorted set range query latency","persistent database latency","benchmark SSDiskDB for my workload","measure LevelDB cache hit rate and latency"]
slug: /performance/
sidebar_position: 1
---

The 1.0 engine, written in Rust, answers about 52,000 reads or 38,000 writes a second on a four-core laptop, and is 1.3 to 2.2 times faster than 0.5 through the same client: see the [benchmarks](/architecture/benchmarks/).

Results depend on the disk, value sizes, cache hit rate, transport and access pattern; measure your own workload. The numbers below are for version 0.5 used inside a Node.js process, without a network. They are single sequential runs on one machine (Windows x64, Node.js 20, i5-12450H, NVMe), embedded API, `durability: "async"`.

## 0.5 benchmark {#results}

`node benchmark/phase1.cjs` (each row compares 0.4.1 with 0.5 where the operation existed):

| Operation | 0.4.1 | 0.5 |
| --- | ---: | ---: |
| `set` (object) | 22,700–23,700 ops/s | 21,000–22,300 ops/s |
| `get` (uncached) | 32,800–34,200 ops/s | 31,400–34,800 ops/s |
| `get` (cache hit) | p50 2.8 µs | p50 4.4–5.2 µs in the benchmark; 2.7 µs steady state |
| `hmget` 10 fields | p50 0.147 ms | p50 0.085 ms |
| `zrange` top 10, 20,000 members | p50 65.5 ms | p50 0.79 ms |
| `zrank`, 20,000 members | p50 68.7 ms | p50 15.8 ms |
| `zrevrange` top 10 | — | p50 1.37 ms |
| `zrangebyscore` 100 members | — | p50 1.10 ms |
| `zincrby` | — | 6,960 ops/s |
| `atomic` (1 check + 3 writes) | — | 6,770 ops/s |
| `cas` | — | 18,400 ops/s |
| Backup, gzip + AES-256-GCM | — | ~32,500 records/s |
| Restore (replace) | — | ~23,000 records/s |

The small `set` difference is per-operation instrumentation (latency histograms, about 0.5 µs per call) and the sorted-set index bookkeeping; `zcard` remains O(n).

## Measuring your workload {#measure}

```bash
cd legacy/node-0.x && npm run build
node benchmark/local.cjs 4000      # core operations
node benchmark/phase1.cjs          # 0.5 features
node benchmark/grpc.cjs            # over gRPC
```

Watch `stats().operations` and `/metrics` (p50/p95/p99 per operation) in production rather than relying on synthetic numbers.

## 1.0 settings {#settings}

The 1.0 engine keeps all data on disk and uses RAM only to make it faster, within a limit it chooses itself. The defaults suit most servers; change one only when your own measurements ask for it.

| Setting | Default | When to change it |
| --- | --- | --- |
| `--memory` | An eighth of the RAM of the machine or container, 16 to 256 MiB | Raise it on a machine that runs only SSDiskDB; lower it when RAM is short |
| `--cache` | On, half of `--memory` | `0` when keys are almost never read twice |
| `--block-cache-size` | Three eighths of `--memory` | Raise it when many different keys are read |
| `--write-buffer-size` | A sixteenth of `--memory` | Raise it for long bursts of writes; the start after a crash takes longer |
| `--bloom-bits-per-key` | `10` | `0` when reads almost never ask for a missing key |
| `--durability` | `async` | `sync` when no acknowledged write may be lost in a power cut. Clients that write at the same time share one disk sync. |

Bloom filters cover files written since they were turned on. A folder from 0.5 opens as it is, and its files get filters as they are compacted.

On Linux and macOS the engine raises its own limit of open files up to the hard limit of its user. Allow at least 8,192 (`LimitNOFILE=` in systemd, `--ulimit nofile=` in Docker) for databases of several gigabytes.

## Trade-offs {#trade-offs}

- Lists, sets, streams and JSON documents are rewritten as one record per change; keep them small.
- `durability: "sync"` adds an fsync to every write.
- Network transports add a round trip per call. Embedding avoids it in 0.5; in 1.0, keep one connection open and send many keys at once.

## Related documentation {#related}

- [Benchmarks of the 1.0 engine](/architecture/benchmarks/)
- [In-memory cache](/features/in-memory-cache/)
- [Monitoring](/monitoring/)
- [Limitations](/architecture/limitations/)
