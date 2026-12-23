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

