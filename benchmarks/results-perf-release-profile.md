# 18.2 Fat LTO and one codegen unit candidate

Measured on Windows-11-10.0.26300-SP0, 12th Gen Intel(R) Core(TM) i5-12450H, 12 logical cores, 15.65 GiB RAM.

Cargo release binary, loopback Go SDK (gRPC Call) and go-redis RESP2, one persistent connection per worker. Each run uses a fresh copy of the 0.5 configuration fixture (configuration schema v2) and a new LevelDB folder. Defaults: value cache off, Bloom off, 8 MiB block cache, 4 MiB write buffer. Tracing disabled. 1024 preloaded 64-byte strings; SET overwrites one key per worker. Mix combines 60% hot GET, 10% missing GET, 20% SET, and 10% MGET-10. Every reply and the final written values are checked. Each row warms up for 200 ms, then measures 1500ms of closed-loop requests, allowing in-flight requests to finish. MGET throughput counts requests, each with ten keys. Results show medians of 3 independent runs and min/max spread. CPU percentage is relative to one core; RSS is sampled after the row. Process counters include the sampling/readback overhead. Windows I/O measures file, socket and device transfers rather than physical disk traffic. Cache hit rate is unavailable when the counters do not advance.

Engine SHA-256: `ddc66f9c4449e7e30b34f520472eeed5d6bbe8a05276d04f1d6ca3faeeb85375`. Extra engine flags: `[]`.

## Network requests

| Durability | Transport | Connections | Operation | Median req/s | Min–max req/s | P50 ms | P95 ms | P99 ms | P99 range ms | CPU % | RSS MiB | Read MiB/s | Write MiB/s | Cache hit % |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| async | grpc | 1 | hot | 743 | 645–1026 | 1.25 | 2.43 | 2.85 | 2.18–3.18 | 83.27 | 16.06 | 0.00 | 13.40 | n/a |
| async | grpc | 1 | miss | 673 | 639–778 | 1.45 | 2.39 | 3.00 | 2.69–3.02 | 84.18 | 16.09 | 0.00 | 12.40 | n/a |
| async | grpc | 1 | set | 581 | 562–606 | 1.67 | 2.64 | 3.28 | 3.17–3.43 | 87.64 | 16.22 | 0.00 | 10.49 | n/a |
| async | grpc | 1 | mget10 | 329 | 311–387 | 1.79 | 14.11 | 22.96 | 21.55–23.64 | 51.70 | 16.30 | 0.00 | 6.08 | n/a |
| async | grpc | 1 | mix | 525 | 516–563 | 1.59 | 2.69 | 14.10 | 5.83–15.88 | 80.42 | 16.30 | 0.00 | 9.66 | n/a |
| async | grpc | 8 | hot | 503 | 488–517 | 15.78 | 19.57 | 24.00 | 22.68–25.33 | 166.19 | 16.85 | 0.00 | 9.21 | n/a |
| async | grpc | 8 | miss | 512 | 493–525 | 15.44 | 19.45 | 23.44 | 20.75–24.83 | 163.42 | 16.94 | 0.00 | 9.30 | n/a |
| async | grpc | 8 | set | 514 | 511–519 | 15.54 | 18.98 | 24.00 | 22.02–25.01 | 162.44 | 17.27 | 0.00 | 9.36 | n/a |
| async | grpc | 8 | mget10 | 480 | 480–501 | 16.09 | 20.64 | 28.82 | 28.18–29.38 | 170.52 | 17.60 | 0.00 | 8.90 | n/a |
| async | grpc | 8 | mix | 504 | 497–520 | 15.78 | 19.23 | 23.64 | 22.85–24.73 | 167.27 | 17.62 | 0.00 | 9.09 | n/a |
| async | grpc | 64 | hot | 492 | 479–501 | 124.85 | 205.54 | 246.44 | 237.64–255.63 | 169.22 | 17.95 | 0.00 | 9.02 | n/a |
| async | grpc | 64 | miss | 505 | 496–509 | 121.25 | 204.97 | 239.52 | 235.74–245.82 | 166.20 | 18.02 | 0.00 | 9.26 | n/a |
| async | grpc | 64 | set | 507 | 488–508 | 118.03 | 208.44 | 234.40 | 225.60–256.55 | 162.24 | 18.30 | 0.00 | 9.49 | n/a |
| async | grpc | 64 | mget10 | 492 | 463–494 | 125.21 | 217.34 | 245.42 | 242.51–317.31 | 174.30 | 18.32 | 0.00 | 9.10 | n/a |
| async | grpc | 64 | mix | 495 | 487–496 | 124.46 | 213.37 | 252.20 | 238.31–262.60 | 167.08 | 18.49 | 0.00 | 9.22 | n/a |
| async | resp | 1 | hot | 3997 | 3937–4215 | 0.00 | 0.71 | 1.17 | 1.02–1.54 | 86.17 | 19.04 | 0.00 | 0.00 | n/a |
| async | resp | 1 | miss | 5778 | 4198–5799 | 0.00 | 0.67 | 0.80 | 0.74–0.85 | 85.79 | 19.05 | 0.00 | 0.00 | n/a |
| async | resp | 1 | set | 3728 | 3693–4119 | 0.00 | 0.74 | 1.03 | 0.82–1.10 | 76.61 | 19.62 | 0.00 | 0.37 | n/a |
| async | resp | 1 | mget10 | 3528 | 2765–3740 | 0.00 | 0.74 | 1.01 | 1.00–2.69 | 73.08 | 19.79 | 0.00 | 0.00 | n/a |
| async | resp | 1 | mix | 4361 | 4093–4497 | 0.00 | 0.71 | 0.89 | 0.76–0.93 | 84.18 | 20.06 | 0.00 | 0.09 | n/a |
| async | resp | 8 | hot | 11222 | 10806–11440 | 0.57 | 1.19 | 1.80 | 1.53–2.48 | 175.84 | 20.91 | 0.00 | 0.00 | n/a |
| async | resp | 8 | miss | 11789 | 11381–12157 | 0.55 | 1.16 | 1.77 | 1.48–2.30 | 174.23 | 20.96 | 0.00 | 0.00 | n/a |
| async | resp | 8 | set | 7324 | 6877–9013 | 1.10 | 1.63 | 3.19 | 1.75–4.07 | 144.84 | 22.65 | 0.00 | 0.72 | n/a |
| async | resp | 8 | mget10 | 7672 | 6895–7930 | 1.10 | 1.53 | 2.22 | 1.77–2.31 | 155.48 | 22.61 | 0.00 | 0.00 | n/a |
| async | resp | 8 | mix | 9589 | 9052–9745 | 0.62 | 1.27 | 1.90 | 1.77–1.90 | 169.38 | 23.13 | 0.00 | 0.19 | n/a |
| async | resp | 64 | hot | 10361 | 9989–10757 | 6.05 | 7.97 | 9.16 | 8.32–11.53 | 170.57 | 23.54 | 0.00 | 0.00 | n/a |
| async | resp | 64 | miss | 11063 | 10749–11717 | 5.60 | 7.38 | 8.23 | 7.37–9.64 | 168.72 | 23.20 | 0.00 | 0.00 | n/a |
| async | resp | 64 | set | 8089 | 7011–8417 | 7.78 | 10.60 | 12.75 | 10.14–12.81 | 157.48 | 21.43 | 0.00 | 0.87 | n/a |
| async | resp | 64 | mget10 | 6317 | 5439–6613 | 9.93 | 12.25 | 15.01 | 12.21–17.01 | 145.91 | 21.49 | 0.00 | 0.00 | n/a |
| async | resp | 64 | mix | 8339 | 8028–9027 | 7.16 | 10.77 | 12.41 | 11.30–16.95 | 157.65 | 21.72 | 0.00 | 0.16 | n/a |
| sync | grpc | 1 | hot | 940 | 893–1129 | 0.96 | 2.00 | 2.45 | 2.11–2.52 | 87.24 | 16.01 | 0.00 | 17.24 | n/a |
| sync | grpc | 1 | miss | 857 | 788–859 | 1.11 | 2.13 | 2.50 | 2.46–2.99 | 85.14 | 16.07 | 0.00 | 15.59 | n/a |
| sync | grpc | 1 | set | 206 | 197–208 | 4.77 | 6.21 | 8.73 | 7.70–14.01 | 35.20 | 16.07 | 0.00 | 3.77 | n/a |
| sync | grpc | 1 | mget10 | 363 | 362–370 | 1.75 | 12.21 | 22.95 | 22.19–23.19 | 57.30 | 16.16 | 0.00 | 6.74 | n/a |
| sync | grpc | 1 | mix | 393 | 390–420 | 1.84 | 5.18 | 13.74 | 6.96–18.45 | 62.26 | 16.34 | 0.00 | 7.14 | n/a |
| sync | grpc | 8 | hot | 515 | 499–534 | 15.39 | 18.62 | 21.47 | 20.88–26.18 | 161.73 | 17.10 | 0.00 | 9.27 | n/a |
| sync | grpc | 8 | miss | 517 | 507–522 | 15.30 | 18.78 | 24.10 | 24.02–24.17 | 158.66 | 17.31 | 0.00 | 9.37 | n/a |
| sync | grpc | 8 | set | 498 | 480–504 | 16.04 | 21.39 | 24.54 | 24.06–26.06 | 157.18 | 17.61 | 0.00 | 9.10 | n/a |
| sync | grpc | 8 | mget10 | 507 | 496–509 | 15.72 | 19.42 | 25.50 | 23.33–28.06 | 170.45 | 17.64 | 0.00 | 9.26 | n/a |
| sync | grpc | 8 | mix | 490 | 477–508 | 16.14 | 20.97 | 25.38 | 24.02–25.59 | 143.66 | 17.70 | 0.00 | 8.91 | n/a |
| sync | grpc | 64 | hot | 494 | 466–497 | 125.06 | 211.34 | 268.31 | 223.65–284.82 | 160.96 | 17.99 | 0.00 | 8.95 | n/a |
| sync | grpc | 64 | miss | 482 | 472–482 | 126.77 | 225.90 | 261.01 | 234.92–291.99 | 168.03 | 18.09 | 0.00 | 8.88 | n/a |
| sync | grpc | 64 | set | 485 | 474–487 | 123.48 | 220.84 | 261.53 | 249.73–284.23 | 156.92 | 18.31 | 0.00 | 8.89 | n/a |
| sync | grpc | 64 | mget10 | 477 | 469–490 | 126.19 | 216.35 | 272.18 | 254.45–289.47 | 174.53 | 18.41 | 0.00 | 8.88 | n/a |
| sync | grpc | 64 | mix | 492 | 492–494 | 124.50 | 212.07 | 252.27 | 232.06–273.49 | 154.28 | 18.55 | 0.00 | 9.15 | n/a |
| sync | resp | 1 | hot | 3863 | 3775–4167 | 0.00 | 0.73 | 1.13 | 1.02–1.52 | 80.61 | 19.24 | 0.00 | 0.00 | n/a |
| sync | resp | 1 | miss | 4988 | 4815–5732 | 0.00 | 0.68 | 0.78 | 0.76–0.79 | 78.85 | 19.24 | 0.00 | 0.00 | n/a |
| sync | resp | 1 | set | 284 | 276–298 | 3.49 | 4.48 | 5.40 | 5.35–6.45 | 18.35 | 19.32 | 0.00 | 0.03 | n/a |
| sync | resp | 1 | mget10 | 3366 | 3031–3584 | 0.00 | 0.76 | 1.03 | 1.01–1.33 | 80.38 | 19.46 | 0.00 | 0.00 | n/a |
| sync | resp | 1 | mix | 1067 | 1066–1077 | 0.51 | 3.61 | 4.37 | 4.17–4.71 | 30.96 | 19.48 | 0.00 | 0.02 | n/a |
| sync | resp | 8 | hot | 10176 | 9438–10952 | 0.59 | 1.28 | 1.82 | 1.74–2.49 | 164.40 | 20.24 | 0.00 | 0.00 | n/a |
| sync | resp | 8 | miss | 11252 | 10535–11915 | 0.56 | 1.20 | 1.74 | 1.48–1.98 | 170.19 | 20.26 | 0.00 | 0.00 | n/a |
| sync | resp | 8 | set | 316 | 307–320 | 25.03 | 27.41 | 33.16 | 29.77–38.10 | 20.97 | 20.27 | 0.00 | 0.03 | n/a |
| sync | resp | 8 | mget10 | 6835 | 6541–7218 | 1.13 | 1.82 | 2.94 | 2.85–3.05 | 154.21 | 20.00 | 0.00 | 0.00 | n/a |
| sync | resp | 8 | mix | 1337 | 1298–1382 | 1.17 | 24.81 | 26.62 | 24.05–26.79 | 38.87 | 20.26 | 0.00 | 0.03 | n/a |
| sync | resp | 64 | hot | 9668 | 9460–9907 | 6.61 | 8.30 | 9.51 | 9.15–9.84 | 162.71 | 20.62 | 0.00 | 0.00 | n/a |
| sync | resp | 64 | miss | 10610 | 9814–10755 | 5.98 | 7.71 | 9.13 | 8.90–11.78 | 170.74 | 20.62 | 0.00 | 0.00 | n/a |
| sync | resp | 64 | set | 313 | 313–313 | 201.29 | 215.86 | 219.10 | 217.91–224.20 | 15.19 | 21.20 | 0.00 | 0.03 | n/a |
| sync | resp | 64 | mget10 | 6891 | 6474–7140 | 9.12 | 11.26 | 13.07 | 12.70–16.31 | 152.00 | 20.78 | 0.00 | 0.00 | n/a |
| sync | resp | 64 | mix | 1209 | 1199–1250 | 7.76 | 201.31 | 211.01 | 195.38–218.32 | 33.36 | 21.30 | 0.00 | 0.03 | n/a |

Throughput spread (max minus min, divided by median): median 6.9%, maximum 51.3%; 7/60 rows exceed 20%. Compare later changes against the full measured ranges, especially for variable rows.

Internal layer measurements were outside this run. Individual network measurements are in the accompanying JSON.

## Comparison and decision

The candidate used `CARGO_PROFILE_RELEASE_LTO=fat` and `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1`; unwinding remained enabled. Windows cold release build time was 6m40s versus 4m53s for the default profile. The engine binary was 19,601,920 bytes versus 27,393,536 bytes.

Across the 60 cases, the geometric mean of candidate/baseline throughput ratios was 0.961x (gRPC 1.024x; RESP 0.901x). Median per-case ratios were 1.064x for gRPC and 0.903x for RESP. The candidate produced 14 disjoint gains and 7 disjoint losses, with 39 overlapping ranges. The loss of RESP throughput and higher tail latencies in several mixed and multi-key workloads outweigh the modest aggregate gRPC gain. Keep the default Cargo release profile.

GitHub Actions will compile that selected release profile on Linux, macOS and Windows. The user must commit and push the changes for this gate to run.

| Durability | Transport | Clients | Operation | Baseline req/s | Candidate req/s | Ratio | Disjoint ranges | Baseline p99 ms | Candidate p99 ms |
|---|---|---:|---|---:|---:|---:|---|---:|---:|
| async | grpc | 1 | hot | 787 | 743 | 0.94x | overlap | 2.98 | 2.85 |
| async | grpc | 1 | mget10 | 483 | 329 | 0.68x | overlap | 17.75 | 22.96 |
| async | grpc | 1 | miss | 643 | 673 | 1.05x | overlap | 2.99 | 3.00 |
| async | grpc | 1 | mix | 582 | 525 | 0.90x | overlap | 3.62 | 14.10 |
| async | grpc | 1 | set | 659 | 581 | 0.88x | overlap | 3.14 | 3.28 |
| async | grpc | 8 | hot | 464 | 503 | 1.08x | overlap | 28.46 | 24.00 |
| async | grpc | 8 | mget10 | 472 | 480 | 1.02x | overlap | 22.09 | 28.82 |
| async | grpc | 8 | miss | 454 | 512 | 1.13x | gain | 24.52 | 23.44 |
| async | grpc | 8 | mix | 491 | 504 | 1.03x | gain | 22.16 | 23.64 |
| async | grpc | 8 | set | 481 | 514 | 1.07x | gain | 24.45 | 24.00 |
| async | grpc | 64 | hot | 468 | 492 | 1.05x | gain | 249.74 | 246.44 |
| async | grpc | 64 | mget10 | 458 | 492 | 1.07x | overlap | 276.03 | 245.42 |
| async | grpc | 64 | miss | 460 | 505 | 1.10x | gain | 270.81 | 239.52 |
| async | grpc | 64 | mix | 456 | 495 | 1.09x | gain | 280.57 | 252.20 |
| async | grpc | 64 | set | 470 | 507 | 1.08x | gain | 274.27 | 234.40 |
| async | resp | 1 | hot | 4641 | 3997 | 0.86x | loss | 0.75 | 1.17 |
| async | resp | 1 | mget10 | 4131 | 3528 | 0.85x | overlap | 0.79 | 1.01 |
| async | resp | 1 | miss | 5372 | 5778 | 1.08x | overlap | 0.74 | 0.80 |
| async | resp | 1 | mix | 4276 | 4361 | 1.02x | overlap | 0.78 | 0.89 |
| async | resp | 1 | set | 4419 | 3728 | 0.84x | overlap | 0.80 | 1.03 |
| async | resp | 8 | hot | 12571 | 11222 | 0.89x | loss | 1.25 | 1.80 |
| async | resp | 8 | mget10 | 8644 | 7672 | 0.89x | overlap | 1.67 | 2.22 |
| async | resp | 8 | miss | 13502 | 11789 | 0.87x | overlap | 1.19 | 1.77 |
| async | resp | 8 | mix | 10610 | 9589 | 0.90x | overlap | 1.33 | 1.90 |
| async | resp | 8 | set | 10008 | 7324 | 0.73x | overlap | 1.64 | 3.19 |
| async | resp | 64 | hot | 11475 | 10361 | 0.90x | overlap | 7.61 | 9.16 |
| async | resp | 64 | mget10 | 7248 | 6317 | 0.87x | overlap | 12.06 | 15.01 |
| async | resp | 64 | miss | 11778 | 11063 | 0.94x | overlap | 7.73 | 8.23 |
| async | resp | 64 | mix | 9649 | 8339 | 0.86x | overlap | 11.22 | 12.41 |
| async | resp | 64 | set | 9618 | 8089 | 0.84x | overlap | 9.39 | 12.75 |
| sync | grpc | 1 | hot | 797 | 940 | 1.18x | gain | 3.03 | 2.45 |
| sync | grpc | 1 | mget10 | 461 | 363 | 0.79x | loss | 20.81 | 22.95 |
| sync | grpc | 1 | miss | 723 | 857 | 1.18x | gain | 2.99 | 2.50 |
| sync | grpc | 1 | mix | 447 | 393 | 0.88x | overlap | 6.32 | 13.74 |
| sync | grpc | 1 | set | 209 | 206 | 0.99x | overlap | 7.52 | 8.73 |
| sync | grpc | 8 | hot | 480 | 515 | 1.07x | gain | 23.04 | 21.47 |
| sync | grpc | 8 | mget10 | 461 | 507 | 1.10x | gain | 25.20 | 25.50 |
| sync | grpc | 8 | miss | 472 | 517 | 1.09x | gain | 27.40 | 24.10 |
| sync | grpc | 8 | mix | 468 | 490 | 1.05x | overlap | 23.90 | 25.38 |
| sync | grpc | 8 | set | 447 | 498 | 1.11x | gain | 26.11 | 24.54 |
| sync | grpc | 64 | hot | 475 | 494 | 1.04x | overlap | 254.68 | 268.31 |
| sync | grpc | 64 | mget10 | 451 | 477 | 1.06x | overlap | 282.85 | 272.18 |
| sync | grpc | 64 | miss | 465 | 482 | 1.04x | overlap | 272.96 | 261.01 |
| sync | grpc | 64 | mix | 456 | 492 | 1.08x | gain | 259.11 | 252.27 |
| sync | grpc | 64 | set | 448 | 485 | 1.08x | overlap | 287.44 | 261.53 |
| sync | resp | 1 | hot | 5556 | 3863 | 0.70x | loss | 0.74 | 1.13 |
| sync | resp | 1 | mget10 | 4931 | 3366 | 0.68x | loss | 0.77 | 1.03 |
| sync | resp | 1 | miss | 4832 | 4988 | 1.03x | overlap | 0.77 | 0.78 |
| sync | resp | 1 | mix | 1173 | 1067 | 0.91x | loss | 4.10 | 4.37 |
| sync | resp | 1 | set | 298 | 284 | 0.95x | overlap | 5.33 | 5.40 |
| sync | resp | 8 | hot | 11464 | 10176 | 0.89x | overlap | 1.27 | 1.82 |
| sync | resp | 8 | mget10 | 7357 | 6835 | 0.93x | overlap | 1.84 | 2.94 |
| sync | resp | 8 | miss | 12110 | 11252 | 0.93x | overlap | 1.23 | 1.74 |
| sync | resp | 8 | mix | 1353 | 1337 | 0.99x | overlap | 26.38 | 26.62 |
| sync | resp | 8 | set | 314 | 316 | 1.00x | overlap | 29.66 | 33.16 |
| sync | resp | 64 | hot | 11749 | 9668 | 0.82x | overlap | 7.88 | 9.51 |
| sync | resp | 64 | mget10 | 6895 | 6891 | 1.00x | overlap | 12.72 | 13.07 |
| sync | resp | 64 | miss | 10785 | 10610 | 0.98x | loss | 8.35 | 9.13 |
| sync | resp | 64 | mix | 1229 | 1209 | 0.98x | overlap | 202.69 | 211.01 |
| sync | resp | 64 | set | 308 | 313 | 1.02x | overlap | 315.63 | 219.10 |

Disjoint throughput ranges: 14 gains, 7 losses, 39 overlapping. Overlap means an effect cannot be separated from run-to-run spread by this comparison.

