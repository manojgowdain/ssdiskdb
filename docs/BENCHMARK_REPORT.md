# Benchmark Report

## 0.5 results (2026-12-14)

Fresh A/B run of `node sdk/benchmark/phase1.cjs` against 0.4.1 (built from the
previous commit) and 0.5 on the same machine (Windows x64, Node.js 20.20.2,
i5-12450H, NVMe), embedded API, sequential, `durability: "async"`, two runs each.

| Operation | 0.4.1 | 0.5 |
|---|---:|---:|
| set (object) | 22,700–23,700 ops/s | 21,000–22,300 ops/s |
| get (uncached) | 32,800–34,200 ops/s | 31,400–34,800 ops/s |
| hmget 10 fields, p50 | 0.147 ms | 0.085 ms |
| zrange top 10 of 20,000, p50 | 65.5 ms | 0.79 ms |
| zrank in 20,000, p50 | 68.7 ms | 15.8 ms |
| zcard of 20,000, p50 | 56.7 ms | 76.4 ms |
| get (cache hit), p50 | 2.8 µs | 4.4–5.2 µs (benchmark); 2.7 µs vs 2.2 µs unwrapped in a 100k-call steady-state loop |
| atomic (1 check, 3 writes) | — | 6,770 ops/s |
| cas | — | 18,400 ops/s |
| backup gzip + AES-GCM | — | ~32,500 records/s |
| restore | — | ~23,000 records/s |

Observations: sorted-set range queries no longer load the set; `zcard` is
unchanged in complexity (it counts index rows) and within run-to-run noise.
Per-operation instrumentation costs about 0.5 µs per call. An earlier draft
used AsyncLocalStorage for it and cost ~15–30% on set/get on Node 20 (promise
hooks); it was replaced before release.

## Historical record

## Scope

This report summarizes the historical measurements recorded in
[`benchmark/results.md`](../benchmark/results.md). No fresh benchmark was run
for this report. These numbers predate the Redis-like collections and RESP
listener and must not be used to claim their performance.

Environment: Windows x64, Node.js 20.19.4, Intel Core i5-12450H, 16 GiB RAM,
local workspace filesystem. Measurements were short, single runs; they are
not service-level guarantees.

## Historical core results

| Operation | Baseline ops/s | Later ops/s | Recorded observation |
|---|---:|---:|---|
| SET object | 38,600 | 22,069 | About 43% below baseline. |
| GET object | 41,300 | 26,486 | About 36% below baseline. |
| EXISTS | 54,500 | 34,473 | About 37% below baseline. |
| DELETE | 36,100 | 34,751 | Near baseline. |
| Hash set + get | 21,300 | 15,444 | Workload samples differ in meaning only as recorded in source report; treat comparison cautiously. |
| Sorted-set set + get | 22,700 | 15,155 | Workload samples differ in meaning only as recorded in source report; treat comparison cautiously. |

Historical local gRPC measurements were approximately 1.1k–1.4k unary ops/s.
Encryption measurements showed increased latency for larger payloads. See
`benchmark/results.md` for p50/p95/p99, sample counts, caveats, and reproduction
commands.

## Interpretation

- The recorded later run regressed core local SET/GET/EXISTS throughput versus
  the old baseline. This is not a performance improvement report.
- Short sample sizes and a single machine/run limit statistical confidence.
- There are no benchmark measurements for lists, sets, advanced structures,
  RESP, remote HTTP, or Redis reference comparisons.
- Whole-value collection serialization may create increasing read/write cost
  as collections grow; measure representative cardinalities before deployment.

## Recommended next benchmark

Run repeated warm and cold trials for each advertised operation, report
throughput and p50/p95/p99 with confidence intervals, include cardinalities and
payload sizes, and compare the same logical workload against Redis 7.x.
Profile memory growth for exact-set `pf*`, list/set/sorted-set value rewrites,
and large streams. Do not introduce performance claims until results are
reproducible on disclosed hardware.
