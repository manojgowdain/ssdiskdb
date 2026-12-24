# Phase 18 performance baseline

Measured on Windows-11-10.0.26300-SP0, 12th Gen Intel(R) Core(TM) i5-12450H, 12 logical cores, 15.65 GiB RAM.

Cargo release binary, loopback Go SDK (gRPC Call) and go-redis RESP2, one persistent connection per worker. Each run uses a fresh copy of the 0.5 configuration fixture (configuration schema v2) and a new LevelDB folder. Defaults: value cache off, Bloom off, 8 MiB block cache, 4 MiB write buffer. Tracing disabled. 1024 preloaded 64-byte strings; SET overwrites one key per worker. Mix combines 60% hot GET, 10% missing GET, 20% SET, and 10% MGET-10. Every reply and the final written values are checked. Each row warms up for 200 ms, then measures 1500ms of closed-loop requests, allowing in-flight requests to finish. MGET throughput counts requests, each with ten keys. Results show medians of 3 independent runs and min/max spread. CPU percentage is relative to one core; RSS is sampled after the row. Process counters include the sampling/readback overhead. Windows I/O measures file, socket and device transfers rather than physical disk traffic. Cache hit rate is unavailable when the counters do not advance.

Engine SHA-256: `389db489347d696fa81a972a6cd348d2e08410d67d2e881382ff50a4d03f1785`. Extra engine flags: `[]`.

## Network requests

| Durability | Transport | Connections | Operation | Median req/s | Min–max req/s | P50 ms | P95 ms | P99 ms | P99 range ms | CPU % | RSS MiB | Read MiB/s | Write MiB/s | Cache hit % |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| async | grpc | 1 | hot | 787 | 636–867 | 1.18 | 2.37 | 2.98 | 2.96–3.08 | 83.74 | 17.47 | 0.00 | 14.39 | n/a |
| async | grpc | 1 | miss | 643 | 632–728 | 1.52 | 2.55 | 2.99 | 2.86–3.29 | 88.01 | 17.49 | 0.00 | 11.63 | n/a |
| async | grpc | 1 | set | 659 | 547–665 | 1.49 | 2.56 | 3.14 | 3.08–3.40 | 85.33 | 17.62 | 0.00 | 11.93 | n/a |
| async | grpc | 1 | mget10 | 483 | 372–498 | 1.78 | 3.04 | 17.75 | 15.56–20.97 | 76.46 | 17.70 | 0.00 | 8.90 | n/a |
| async | grpc | 1 | mix | 582 | 532–612 | 1.57 | 2.72 | 3.62 | 3.44–7.56 | 81.49 | 17.71 | 0.00 | 10.52 | n/a |
| async | grpc | 8 | hot | 464 | 421–495 | 16.80 | 21.69 | 28.46 | 21.30–64.47 | 147.80 | 18.42 | 0.00 | 8.39 | n/a |
| async | grpc | 8 | miss | 454 | 443–472 | 17.53 | 21.96 | 24.52 | 22.42–29.81 | 152.74 | 18.63 | 0.00 | 8.12 | n/a |
| async | grpc | 8 | set | 481 | 473–486 | 16.46 | 20.44 | 24.45 | 22.03–32.91 | 157.30 | 18.66 | 0.00 | 8.67 | n/a |
| async | grpc | 8 | mget10 | 472 | 466–490 | 16.87 | 20.32 | 22.09 | 21.83–23.14 | 166.75 | 18.70 | 0.00 | 8.68 | n/a |
| async | grpc | 8 | mix | 491 | 478–491 | 16.45 | 20.45 | 22.16 | 21.79–23.12 | 159.05 | 18.68 | 0.00 | 8.77 | n/a |
| async | grpc | 64 | hot | 468 | 464–471 | 131.31 | 212.19 | 249.74 | 246.83–259.47 | 162.06 | 19.39 | 0.00 | 8.51 | n/a |
| async | grpc | 64 | miss | 460 | 452–472 | 131.93 | 226.79 | 270.81 | 245.82–286.30 | 157.47 | 19.38 | 0.00 | 8.39 | n/a |
| async | grpc | 64 | set | 470 | 460–473 | 128.55 | 228.92 | 274.27 | 255.41–290.10 | 169.68 | 19.71 | 0.00 | 8.69 | n/a |
| async | grpc | 64 | mget10 | 458 | 453–472 | 132.59 | 224.57 | 276.03 | 264.28–280.09 | 157.85 | 19.95 | 0.00 | 8.46 | n/a |
| async | grpc | 64 | mix | 456 | 452–469 | 130.55 | 228.29 | 280.57 | 260.91–286.45 | 161.59 | 20.06 | 0.00 | 8.50 | n/a |
| async | resp | 1 | hot | 4641 | 4253–5872 | 0.00 | 0.69 | 0.75 | 0.75–1.01 | 85.38 | 20.67 | 0.00 | 0.00 | n/a |
| async | resp | 1 | miss | 5372 | 4675–5594 | 0.00 | 0.68 | 0.74 | 0.74–0.75 | 87.02 | 20.68 | 0.00 | 0.00 | n/a |
| async | resp | 1 | set | 4419 | 3646–5227 | 0.00 | 0.71 | 0.80 | 0.76–0.83 | 85.29 | 21.31 | 0.00 | 0.44 | n/a |
| async | resp | 1 | mget10 | 4131 | 3379–4301 | 0.00 | 0.71 | 0.79 | 0.78–0.99 | 82.41 | 21.42 | 0.00 | 0.00 | n/a |
| async | resp | 1 | mix | 4276 | 4129–5396 | 0.00 | 0.70 | 0.78 | 0.75–0.81 | 89.35 | 21.69 | 0.00 | 0.09 | n/a |
| async | resp | 8 | hot | 12571 | 11513–13062 | 0.55 | 1.15 | 1.25 | 1.21–1.33 | 183.01 | 22.18 | 0.00 | 0.00 | n/a |
| async | resp | 8 | miss | 13502 | 12045–14488 | 0.54 | 1.10 | 1.19 | 1.17–1.46 | 183.89 | 22.28 | 0.00 | 0.00 | n/a |
| async | resp | 8 | set | 10008 | 8700–10686 | 0.59 | 1.22 | 1.64 | 1.35–2.45 | 162.87 | 24.58 | 0.00 | 0.99 | n/a |
| async | resp | 8 | mget10 | 8644 | 7579–8859 | 1.07 | 1.28 | 1.67 | 1.67–1.92 | 159.60 | 24.77 | 0.00 | 0.00 | n/a |
| async | resp | 8 | mix | 10610 | 9573–11343 | 0.57 | 1.18 | 1.33 | 1.31–1.72 | 165.50 | 21.14 | 0.00 | 0.21 | n/a |
| async | resp | 64 | hot | 11475 | 8039–12001 | 5.68 | 7.24 | 7.61 | 7.56–18.69 | 167.51 | 21.96 | 0.00 | 0.00 | n/a |
| async | resp | 64 | miss | 11778 | 11278–12593 | 5.53 | 6.96 | 7.73 | 7.27–7.96 | 176.84 | 21.49 | 0.00 | 0.00 | n/a |
| async | resp | 64 | set | 9618 | 7454–10552 | 6.85 | 8.76 | 9.39 | 9.10–13.21 | 162.35 | 23.68 | 0.00 | 0.94 | n/a |
| async | resp | 64 | mget10 | 7248 | 6045–7550 | 9.20 | 10.99 | 12.06 | 11.35–13.67 | 152.45 | 23.83 | 0.00 | 0.00 | n/a |
| async | resp | 64 | mix | 9649 | 8808–11829 | 6.62 | 9.36 | 11.22 | 9.60–11.70 | 157.36 | 24.37 | 0.00 | 0.19 | n/a |
| sync | grpc | 1 | hot | 797 | 741–827 | 1.14 | 2.33 | 3.03 | 2.83–3.16 | 88.98 | 17.47 | 0.00 | 14.49 | n/a |
| sync | grpc | 1 | miss | 723 | 653–739 | 1.30 | 2.37 | 2.99 | 2.78–2.99 | 86.57 | 17.49 | 0.00 | 13.02 | n/a |
| sync | grpc | 1 | set | 209 | 199–218 | 4.54 | 6.34 | 7.52 | 6.86–12.85 | 37.23 | 17.51 | 0.00 | 3.79 | n/a |
| sync | grpc | 1 | mget10 | 461 | 375–473 | 1.79 | 2.92 | 20.81 | 18.61–21.50 | 76.33 | 17.60 | 0.00 | 8.47 | n/a |
| sync | grpc | 1 | mix | 447 | 409–451 | 1.84 | 5.00 | 6.32 | 5.65–6.35 | 68.56 | 17.60 | 0.00 | 8.13 | n/a |
| sync | grpc | 8 | hot | 480 | 461–493 | 16.32 | 20.80 | 23.04 | 22.05–26.53 | 148.67 | 18.35 | 0.00 | 8.62 | n/a |
| sync | grpc | 8 | miss | 472 | 418–485 | 16.77 | 21.01 | 27.40 | 22.07–37.30 | 154.30 | 18.39 | 0.00 | 8.51 | n/a |
| sync | grpc | 8 | set | 447 | 441–456 | 17.96 | 22.82 | 26.11 | 25.43–26.76 | 152.92 | 19.13 | 0.00 | 8.09 | n/a |
| sync | grpc | 8 | mget10 | 461 | 451–469 | 17.24 | 21.11 | 25.20 | 23.69–25.43 | 157.09 | 19.07 | 0.00 | 8.52 | n/a |
| sync | grpc | 8 | mix | 468 | 463–492 | 16.88 | 21.28 | 23.90 | 22.69–24.93 | 156.32 | 19.11 | 0.00 | 8.46 | n/a |
| sync | grpc | 64 | hot | 475 | 473–475 | 128.34 | 215.13 | 254.68 | 249.06–263.10 | 163.27 | 19.36 | 0.00 | 8.68 | n/a |
| sync | grpc | 64 | miss | 465 | 461–482 | 131.43 | 223.45 | 272.96 | 236.56–290.92 | 156.72 | 19.47 | 0.00 | 8.47 | n/a |
| sync | grpc | 64 | set | 448 | 446–490 | 131.25 | 232.56 | 287.44 | 234.01–319.80 | 167.61 | 20.18 | 0.00 | 8.50 | n/a |
| sync | grpc | 64 | mget10 | 451 | 449–470 | 133.51 | 235.00 | 282.85 | 274.71–295.47 | 175.54 | 20.22 | 0.00 | 8.33 | n/a |
| sync | grpc | 64 | mix | 456 | 454–462 | 134.13 | 224.72 | 259.11 | 256.85–296.73 | 166.03 | 20.43 | 0.00 | 8.55 | n/a |
| sync | resp | 1 | hot | 5556 | 4364–6539 | 0.00 | 0.67 | 0.74 | 0.74–0.81 | 89.43 | 21.11 | 0.00 | 0.00 | n/a |
| sync | resp | 1 | miss | 4832 | 4188–6347 | 0.00 | 0.69 | 0.77 | 0.74–0.80 | 82.54 | 21.11 | 0.00 | 0.00 | n/a |
| sync | resp | 1 | set | 298 | 295–299 | 3.29 | 4.23 | 5.33 | 4.60–5.47 | 16.48 | 21.20 | 0.00 | 0.03 | n/a |
| sync | resp | 1 | mget10 | 4931 | 4010–5446 | 0.00 | 0.68 | 0.77 | 0.77–0.80 | 81.80 | 21.12 | 0.00 | 0.00 | n/a |
| sync | resp | 1 | mix | 1173 | 1139–1193 | 0.50 | 3.53 | 4.10 | 4.06–4.15 | 33.59 | 21.14 | 0.00 | 0.02 | n/a |
| sync | resp | 8 | hot | 11464 | 10899–11538 | 0.56 | 1.15 | 1.27 | 1.26–1.63 | 179.88 | 21.78 | 0.00 | 0.00 | n/a |
| sync | resp | 8 | miss | 12110 | 11452–12755 | 0.55 | 1.14 | 1.23 | 1.23–1.39 | 184.13 | 21.75 | 0.00 | 0.00 | n/a |
| sync | resp | 8 | set | 314 | 308–320 | 25.29 | 28.40 | 29.66 | 29.44–32.68 | 20.48 | 21.77 | 0.00 | 0.03 | n/a |
| sync | resp | 8 | mget10 | 7357 | 6232–8826 | 1.12 | 1.64 | 1.84 | 1.65–3.26 | 159.35 | 21.66 | 0.00 | 0.00 | n/a |
| sync | resp | 8 | mix | 1353 | 1331–1382 | 1.22 | 22.10 | 26.38 | 23.91–27.18 | 36.12 | 21.86 | 0.00 | 0.03 | n/a |
| sync | resp | 64 | hot | 11749 | 9631–13002 | 5.67 | 7.29 | 7.88 | 7.19–8.96 | 171.41 | 22.40 | 0.00 | 0.00 | n/a |
| sync | resp | 64 | miss | 10785 | 10780–12559 | 5.96 | 7.28 | 8.35 | 7.98–8.70 | 182.58 | 22.20 | 0.00 | 0.00 | n/a |
| sync | resp | 64 | set | 308 | 274–321 | 197.69 | 306.84 | 315.63 | 206.03–347.41 | 21.29 | 22.53 | 0.00 | 0.03 | n/a |
| sync | resp | 64 | mget10 | 6895 | 6577–7382 | 9.27 | 11.78 | 12.72 | 11.41–16.33 | 156.03 | 22.59 | 0.00 | 0.00 | n/a |
| sync | resp | 64 | mix | 1229 | 1224–1238 | 7.38 | 198.08 | 202.69 | 201.47–207.55 | 33.26 | 22.53 | 0.00 | 0.03 | n/a |

Throughput spread (max minus min, divided by median): median 11.8%, maximum 44.7%; 16/60 rows exceed 20%. Compare later changes against the full measured ranges, especially for variable rows.

## Hot point operations inside the engine

One caller; direct LevelDB and AsyncStorage use the same encoded record as Core. Writes overwrite the same record; every read and final value is checked.

| Durability | Layer | Operation | Median req/s | Min–max req/s | P50 μs | P95 μs | P99 μs |
|---|---|---|---:|---:|---:|---:|---:|
| async | leveldb | get | 1316812 | 945984–1612539 | 0.60 | 1.10 | 1.20 |
| async | leveldb | set | 216043 | 163581–248170 | 4.00 | 6.20 | 10.50 |
| async | async-storage | get | 74105 | 50094–78403 | 14.50 | 25.70 | 32.20 |
| async | async-storage | set | 55131 | 39357–63035 | 17.40 | 20.10 | 49.70 |
| async | core | get | 53254 | 41110–57822 | 16.40 | 27.30 | 48.80 |
| async | core | set | 49252 | 32876–49622 | 18.60 | 28.90 | 60.40 |
| sync | leveldb | get | 1167379 | 949271–1506705 | 0.60 | 1.00 | 1.10 |
| sync | leveldb | set | 332 | 328–332 | 2919.90 | 3469.30 | 4211.60 |
| sync | async-storage | get | 62936 | 61215–441753 | 15.30 | 29.70 | 43.20 |
| sync | async-storage | set | 323 | 321–324 | 3014.80 | 3532.60 | 4238.00 |
| sync | core | get | 41691 | 36470–49620 | 21.20 | 33.30 | 58.10 |
| sync | core | set | 318 | 311–320 | 3079.10 | 3666.30 | 4418.90 |

Individual measurements, sample counts and exact timings are in the accompanying JSON.

## 18.2 Release profile experiment

Fat LTO with one codegen unit built on Windows in 6m40s versus 4m53s for the default profile. Full 180-sample comparison showed geometric mean throughput 0.961x overall (gRPC 1.024x; RESP 0.901x). Retain the default release profile. See [release profile comparison](results-perf-release-profile.md) for all rows and observed ranges.

# Phase 18: before and after (step 18.11)

Measured 2026-12-24 on the home PC. The tables above come from another computer and load generator, so the old engine
(before Phase 18) was measured again here, taking turns with the new one: `benchmarks/ab/run.py`, 100,000 keys,
700 ms per cell, medians of 3 runs, both engines with their own defaults. Raw rows: `results-perf-after.json`.
The spread is (highest - lowest) / median; with 1 connection and in `sync` it is often large.

`async` durability:

| Protocol | Workload | Conns | before ops/s | spread | p50 ms | p99 ms | CPU µs/op | after ops/s | spread | p50 ms | p99 ms | CPU µs/op | after / before |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| grpc | get-hot | 1 | 1,721 | 64% | 0.265 | 3.404 | 358.9 | 5,022 | 75% | 0.139 | 0.773 | 132.9 | 2.92x |
| grpc | get-hot | 8 | 13,078 | 27% | 0.557 | 1.489 | 333.6 | 17,697 | 31% | 0.397 | 1.255 | 168.4 | 1.35x |
| grpc | get-hot | 64 | 15,709 | 17% | 3.663 | 15.536 | 267.4 | 21,840 | 31% | 2.558 | 10.821 | 186.5 | 1.39x |
| grpc | get-missing | 1 | 1,867 | 37% | 0.233 | 7.502 | 247.2 | 5,403 | 23% | 0.136 | 0.730 | 122.1 | 2.89x |
| grpc | get-missing | 8 | 13,500 | 33% | 0.534 | 1.613 | 302.9 | 19,643 | 13% | 0.366 | 1.042 | 180.8 | 1.46x |
| grpc | get-missing | 64 | 14,877 | 17% | 3.780 | 16.447 | 240.2 | 21,469 | 4% | 2.565 | 9.874 | 183.9 | 1.44x |
| grpc | mget-10 | 1 | 1,852 | 80% | 0.300 | 2.173 | 309.2 | 4,028 | 23% | 0.210 | 0.529 | 211.3 | 2.17x |
| grpc | mget-10 | 8 | 7,788 | 6% | 0.909 | 2.638 | 495.0 | 10,173 | 9% | 0.702 | 1.863 | 381.3 | 1.31x |
| grpc | mget-10 | 64 | 9,365 | 7% | 5.564 | 25.335 | 520.5 | 11,389 | 16% | 4.471 | 24.109 | 410.9 | 1.22x |
| grpc | set | 1 | 1,407 | 75% | 0.241 | 11.257 | 281.8 | 4,460 | 85% | 0.153 | 0.683 | 135.6 | 3.17x |
| grpc | set | 8 | 11,929 | 7% | 0.587 | 1.714 | 351.5 | 16,975 | 9% | 0.420 | 1.230 | 232.4 | 1.42x |
| grpc | set | 64 | 15,210 | 3% | 3.680 | 16.273 | 280.4 | 19,700 | 8% | 2.816 | 12.256 | 224.0 | 1.30x |
| grpc | mix | 1 | 1,759 | 46% | 0.236 | 12.481 | 282.6 | 4,866 | 48% | 0.156 | 0.377 | 140.8 | 2.77x |
| grpc | mix | 8 | 13,154 | 2% | 0.562 | 1.420 | 345.2 | 17,678 | 9% | 0.402 | 1.212 | 201.6 | 1.34x |
| grpc | mix | 64 | 13,891 | 13% | 3.802 | 19.506 | 274.8 | 19,601 | 8% | 2.803 | 13.598 | 217.7 | 1.41x |
| resp | get-hot | 1 | 8,028 | 19% | 0.118 | 0.228 | 144.5 | 17,022 | 8% | 0.055 | 0.119 | 46.7 | 2.12x |
| resp | get-hot | 8 | 12,111 | 23% | 0.644 | 1.016 | 160.2 | 44,302 | 15% | 0.174 | 0.332 | 91.5 | 3.66x |
| resp | get-hot | 64 | 12,107 | 16% | 5.184 | 7.788 | 167.0 | 50,881 | 12% | 0.945 | 11.582 | 73.4 | 4.20x |
| resp | get-missing | 1 | 8,242 | 16% | 0.117 | 0.211 | 155.2 | 16,357 | 15% | 0.049 | 0.143 | 50.8 | 1.98x |
| resp | get-missing | 8 | 13,958 | 18% | 0.561 | 0.754 | 145.6 | 43,898 | 14% | 0.174 | 0.327 | 96.4 | 3.14x |
| resp | get-missing | 64 | 12,251 | 8% | 5.107 | 6.965 | 150.8 | 53,198 | 13% | 1.115 | 2.865 | 68.6 | 4.34x |
| resp | mget-10 | 1 | 4,383 | 37% | 0.205 | 0.451 | 254.2 | 6,360 | 20% | 0.143 | 0.315 | 129.6 | 1.45x |
| resp | mget-10 | 8 | 6,951 | 4% | 1.095 | 1.628 | 222.4 | 15,085 | 19% | 0.493 | 1.071 | 280.1 | 2.17x |
| resp | mget-10 | 64 | 6,630 | 13% | 9.200 | 12.795 | 223.9 | 14,844 | 17% | 1.602 | 39.631 | 298.2 | 2.24x |
| resp | set | 1 | 7,544 | 10% | 0.119 | 0.208 | 156.4 | 13,327 | 15% | 0.062 | 0.179 | 66.4 | 1.77x |
| resp | set | 8 | 11,043 | 8% | 0.691 | 1.029 | 171.0 | 32,658 | 2% | 0.230 | 0.473 | 129.9 | 2.96x |
| resp | set | 64 | 11,307 | 14% | 5.563 | 7.369 | 170.0 | 36,215 | 13% | 1.381 | 11.640 | 130.5 | 3.20x |
| resp | mix | 1 | 7,339 | 5% | 0.124 | 0.225 | 164.1 | 13,394 | 19% | 0.067 | 0.159 | 76.0 | 1.82x |
| resp | mix | 8 | 11,280 | 5% | 0.674 | 1.038 | 183.3 | 37,457 | 11% | 0.204 | 0.401 | 113.3 | 3.32x |
| resp | mix | 64 | 11,046 | 30% | 5.452 | 10.792 | 167.7 | 47,886 | 7% | 1.097 | 10.328 | 92.9 | 4.34x |

`sync` durability:

| Protocol | Workload | Conns | before ops/s | spread | p50 ms | p99 ms | CPU µs/op | after ops/s | spread | p50 ms | p99 ms | CPU µs/op | after / before |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| grpc | set | 1 | 525 | 53% | 1.726 | 14.543 | 355.7 | 657 | 30% | 1.439 | 2.281 | 267.7 | 1.25x |
| grpc | set | 8 | 3,304 | 42% | 2.317 | 4.029 | 397.1 | 3,219 | 38% | 2.414 | 3.654 | 393.5 | 0.97x |
| grpc | set | 64 | 13,233 | 21% | 4.129 | 10.706 | 283.9 | 15,806 | 46% | 3.529 | 9.074 | 268.2 | 1.19x |
| grpc | mix | 1 | 1,122 | 26% | 0.329 | 11.375 | 393.8 | 2,617 | 10% | 0.181 | 1.574 | 203.0 | 2.33x |
| grpc | mix | 8 | 10,132 | 12% | 0.475 | 2.829 | 358.3 | 12,225 | 22% | 0.317 | 2.722 | 233.1 | 1.21x |
| grpc | mix | 64 | 15,209 | 30% | 3.619 | 16.091 | 280.7 | 19,630 | 19% | 2.708 | 11.296 | 226.9 | 1.29x |
| resp | set | 1 | 622 | 46% | 1.314 | 3.043 | 756.8 | 673 | 19% | 1.353 | 2.664 | 646.1 | 1.08x |
| resp | set | 8 | 644 | 7% | 11.686 | 19.333 | 821.3 | 2,931 | 23% | 2.488 | 4.054 | 355.9 | 4.55x |
| resp | set | 64 | 561 | 19% | 101.473 | 107.202 | 1030.8 | 18,349 | 8% | 3.154 | 7.841 | 194.3 | 32.69x |
| resp | mix | 1 | 2,694 | 22% | 0.175 | 1.520 | 282.1 | 2,632 | 11% | 0.134 | 2.464 | 200.5 | 0.98x |
| resp | mix | 8 | 3,549 | 27% | 1.977 | 6.110 | 312.8 | 16,182 | 15% | 0.102 | 2.671 | 109.6 | 4.56x |
| resp | mix | 64 | 3,395 | 12% | 17.827 | 28.878 | 274.0 | 44,167 | 17% | 0.966 | 6.354 | 106.5 | 13.01x |

What did not get better:

- p99 with 64 Redis connections sending as fast as they can is higher for `GET` of hot keys, `SET` and above all
  `MGET` (12.8 to 39.6 ms), while the engine does 2.2 to 4.2 times the work. At the same request rate the p99 was
  lower on all four Redis workloads tested ([details](results-phase-18-ab.md)); that test ran on the build before
  the last change (`pread`, Bloom filters).
- `sync` gRPC `SET` with 8 connections (0.97x) and `sync` Redis mix with 1 (0.98x): no difference outside the spread.

Data larger than RAM, large hashes and writes per fsync are in [results-phase-18-ab.md](results-phase-18-ab.md).
