# Benchmark Report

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
