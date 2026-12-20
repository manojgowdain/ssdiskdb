# Paired Rust and Node 0.5 benchmark

Measured on Windows-10-10.0.19045-SP0, Intel(R) Core(TM) i5-8265U CPU @ 1.60GHz, 8 logical cores, 15.88 GiB RAM. Both engines used the same Node v20.20.2 client and loopback gRPC, fresh LevelDB folders and 1000 operations in single-key rows. Rust used the Cargo release profile.

Each variant seeded data, shut down, reopened the folder and verified a known record before measuring. Each request was checked for correct results. Reopened reads start with an empty application cache; host filesystem caches were not flushed. Batches report requests per second and their item count in the raw JSON. Cache hit rate uses counter deltas and is unavailable when neither counter advances. CPU is engine process CPU as a percentage of one logical core. RSS is the end-of-row resident memory. Windows I/O counters include file, network and device transfers; they cannot isolate physical disk traffic. Linux uses process storage I/O counters. The raw JSON retains sample durations, item throughput, error counts and measurements.

## Throughput comparison

| Node configuration | Rust configuration | Operation | Node ops/s | Rust ops/s | Rust / Node |
|---|---|---|---:|---:|---:|
| node-cache0-bloom0 | rust-cache0-bloom0 | get-reopened | 718 | 965 | 1.34x |
| node-cache0-bloom0 | rust-cache0-bloom0 | get-hot | 689 | 735 | 1.07x |
| node-cache0-bloom0 | rust-cache0-bloom0 | get-miss | 990 | 985 | 0.99x |
| node-cache0-bloom0 | rust-cache0-bloom0 | set | 880 | 665 | 0.76x |
| node-cache0-bloom0 | rust-cache0-bloom0 | ttl-set | 981 | 751 | 0.77x |
| node-cache0-bloom0 | rust-cache0-bloom0 | mset-10 | 518 | 598 | 1.15x |
| node-cache0-bloom0 | rust-cache0-bloom0 | mget-10 | 582 | 453 | 0.78x |
| node-cache0-bloom0 | rust-cache0-bloom0 | mset-100 | 283 | 302 | 1.07x |
| node-cache0-bloom0 | rust-cache0-bloom0 | mget-100 | 387 | 390 | 1.01x |
| node-cache0-bloom0 | rust-cache0-bloom0 | scan-page-100 | 347 | 212 | 0.61x |
| node-cache0-bloom0 | rust-cache0-bloom0 | mixed-8-clients | 1458 | 1440 | 0.99x |
| node-cache0-bloom0 | rust-cache0-bloom0 | reconnect-get | 99 | 78 | 0.78x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | get-reopened | 414 | 733 | 1.77x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | get-hot | 536 | 985 | 1.84x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | get-miss | 1016 | 1271 | 1.25x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | set | 739 | 1425 | 1.93x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | ttl-set | 538 | 1187 | 2.20x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | mset-10 | 375 | 682 | 1.82x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | mget-10 | 430 | 750 | 1.74x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | mset-100 | 135 | 488 | 3.60x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | mget-100 | 222 | 700 | 3.15x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | scan-page-100 | 161 | 423 | 2.62x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | mixed-8-clients | 1241 | 2898 | 2.34x |
| node-cache4096-bloom0 | rust-cache4096-bloom0 | reconnect-get | 81 | 104 | 1.28x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | get-reopened | 414 | 768 | 1.86x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | get-hot | 536 | 1235 | 2.31x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | get-miss | 1016 | 1212 | 1.19x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | set | 739 | 951 | 1.29x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | ttl-set | 538 | 1509 | 2.80x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | mset-10 | 375 | 1121 | 2.99x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | mget-10 | 430 | 1167 | 2.71x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | mset-100 | 135 | 439 | 3.24x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | mget-100 | 222 | 687 | 3.10x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | scan-page-100 | 161 | 369 | 2.29x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | mixed-8-clients | 1241 | 2727 | 2.20x |
| node-cache4096-bloom0 | rust-cache4096-bloom10 | reconnect-get | 81 | 92 | 1.13x |

## Per-configuration measurements

### node-cache0-bloom0

| Operation | Ops/s | P50 ms | P95 ms | P99 ms | Cache hit % | CPU % | RAM MiB | I/O read MiB/s | I/O write MiB/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| get-reopened | 718 | 1.265 | 2.197 | 3.355 | unavailable | 78.80 | 75.21 | 0.01 | 0.00 |
| get-hot | 689 | 1.271 | 2.454 | 4.805 | unavailable | 73.55 | 78.69 | 0.00 | 0.00 |
| get-miss | 990 | 0.870 | 1.848 | 2.540 | unavailable | 64.47 | 81.22 | 0.00 | 0.00 |
| set | 880 | 0.941 | 1.785 | 4.104 | unavailable | 64.16 | 83.23 | 0.00 | 0.07 |
| ttl-set | 981 | 0.896 | 1.648 | 2.586 | unavailable | 70.30 | 87.10 | 0.00 | 0.11 |
| mset-10 | 518 | 1.635 | 3.284 | 5.170 | unavailable | 47.94 | 87.26 | 0.00 | 0.14 |
| mget-10 | 582 | 1.494 | 2.905 | 3.568 | unavailable | 59.15 | 88.46 | 0.00 | 0.00 |
| mset-100 | 283 | 3.243 | 5.403 | 6.323 | unavailable | 84.99 | 108.46 | 0.00 | 0.99 |
| mget-100 | 387 | 2.336 | 4.376 | 6.679 | unavailable | 61.70 | 113.25 | 0.00 | 0.00 |
| scan-page-100 | 347 | 2.646 | 4.476 | 5.979 | unavailable | 70.56 | 122.12 | 0.00 | 0.00 |
| mixed-8-clients | 1458 | 5.061 | 8.896 | 10.814 | unavailable | 62.12 | 125.29 | 0.00 | 0.02 |
| reconnect-get | 99 | 9.388 | 13.566 | 14.689 | unavailable | 7.15 | 126.36 | 0.00 | 0.00 |

### node-cache4096-bloom0

| Operation | Ops/s | P50 ms | P95 ms | P99 ms | Cache hit % | CPU % | RAM MiB | I/O read MiB/s | I/O write MiB/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| get-reopened | 414 | 2.159 | 3.803 | 6.846 | 0.00 | 66.84 | 76.99 | 0.00 | 0.00 |
| get-hot | 536 | 1.745 | 2.905 | 4.243 | 100.00 | 64.60 | 80.29 | 0.00 | 0.00 |
| get-miss | 1016 | 0.921 | 1.412 | 2.075 | 0.00 | 63.66 | 82.61 | 0.00 | 0.00 |
| set | 739 | 1.172 | 2.099 | 4.916 | unavailable | 65.12 | 85.55 | 0.00 | 0.06 |
| ttl-set | 538 | 1.815 | 2.540 | 3.593 | unavailable | 68.54 | 89.50 | 0.00 | 0.06 |
| mset-10 | 375 | 2.494 | 3.907 | 6.308 | unavailable | 47.54 | 89.86 | 0.00 | 0.10 |
| mget-10 | 430 | 2.185 | 2.916 | 4.007 | unavailable | 26.52 | 91.04 | 0.00 | 0.00 |
| mset-100 | 135 | 6.956 | 9.621 | 22.321 | unavailable | 76.10 | 110.90 | 0.00 | 0.47 |
| mget-100 | 222 | 4.289 | 6.533 | 10.176 | unavailable | 67.67 | 116.06 | 0.00 | 0.00 |
| scan-page-100 | 161 | 5.634 | 9.337 | 17.292 | unavailable | 82.27 | 113.97 | 0.00 | 0.00 |
| mixed-8-clients | 1241 | 6.017 | 9.491 | 11.856 | 100.00 | 57.96 | 117.70 | 0.00 | 0.02 |
| reconnect-get | 81 | 11.696 | 17.623 | 22.588 | 100.00 | 12.92 | 118.60 | 0.00 | 0.00 |

### rust-cache0-bloom0

| Operation | Ops/s | P50 ms | P95 ms | P99 ms | Cache hit % | CPU % | RAM MiB | I/O read MiB/s | I/O write MiB/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| get-reopened | 965 | 0.889 | 1.742 | 2.985 | unavailable | 47.76 | 10.71 | 0.00 | 0.00 |
| get-hot | 735 | 1.238 | 2.198 | 3.619 | unavailable | 27.39 | 10.89 | 0.00 | 0.00 |
| get-miss | 985 | 0.927 | 1.541 | 4.147 | unavailable | 44.86 | 10.92 | 0.00 | 0.00 |
| set | 665 | 1.387 | 2.135 | 3.041 | unavailable | 34.08 | 11.18 | 0.00 | 0.05 |
| ttl-set | 751 | 1.212 | 1.800 | 2.466 | unavailable | 26.59 | 11.43 | 0.00 | 0.06 |
| mset-10 | 598 | 1.589 | 2.066 | 3.236 | unavailable | 25.25 | 11.70 | 0.00 | 0.12 |
| mget-10 | 453 | 1.766 | 4.938 | 7.710 | unavailable | 3.36 | 11.87 | 0.00 | 0.00 |
| mset-100 | 302 | 3.253 | 4.249 | 5.779 | unavailable | 39.84 | 13.09 | 0.00 | 0.83 |
| mget-100 | 390 | 2.560 | 3.290 | 4.024 | unavailable | 21.35 | 13.13 | 0.00 | 0.00 |
| scan-page-100 | 212 | 4.521 | 7.334 | 8.901 | unavailable | 31.10 | 13.28 | 0.00 | 0.00 |
| mixed-8-clients | 1440 | 5.108 | 9.784 | 15.048 | unavailable | 52.21 | 14.29 | 0.00 | 0.02 |
| reconnect-get | 78 | 11.725 | 20.610 | 24.398 | unavailable | 8.99 | 14.30 | 0.00 | 0.00 |

### rust-cache4096-bloom0

| Operation | Ops/s | P50 ms | P95 ms | P99 ms | Cache hit % | CPU % | RAM MiB | I/O read MiB/s | I/O write MiB/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| get-reopened | 733 | 1.194 | 2.367 | 4.278 | 0.00 | 33.61 | 11.23 | 0.00 | 0.00 |
| get-hot | 985 | 0.910 | 1.658 | 2.112 | 100.00 | 32.84 | 11.39 | 0.00 | 0.00 |
| get-miss | 1271 | 0.656 | 1.397 | 2.404 | 0.00 | 36.94 | 11.40 | 0.00 | 0.00 |
| set | 1425 | 0.613 | 1.075 | 1.587 | unavailable | 47.10 | 11.66 | 0.00 | 0.11 |
| ttl-set | 1187 | 0.730 | 1.365 | 2.164 | unavailable | 38.46 | 11.95 | 0.00 | 0.12 |
| mset-10 | 682 | 1.404 | 2.093 | 3.703 | unavailable | 19.78 | 12.23 | 0.00 | 0.14 |
| mget-10 | 750 | 1.230 | 2.044 | 3.952 | unavailable | 27.61 | 12.32 | 0.00 | 0.00 |
| mset-100 | 488 | 1.867 | 3.064 | 3.553 | unavailable | 39.12 | 13.49 | 0.00 | 1.43 |
| mget-100 | 700 | 1.364 | 1.948 | 2.146 | unavailable | 45.44 | 13.62 | 0.00 | 0.00 |
| scan-page-100 | 423 | 2.260 | 2.969 | 4.114 | unavailable | 55.07 | 13.83 | 0.00 | 0.00 |
| mixed-8-clients | 2898 | 2.490 | 4.683 | 7.037 | 100.00 | 36.04 | 14.61 | 0.00 | 0.03 |
| reconnect-get | 104 | 8.977 | 12.213 | 16.183 | 100.00 | 4.41 | 14.67 | 0.00 | 0.00 |

### rust-cache4096-bloom10

| Operation | Ops/s | P50 ms | P95 ms | P99 ms | Cache hit % | CPU % | RAM MiB | I/O read MiB/s | I/O write MiB/s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| get-reopened | 768 | 1.155 | 2.107 | 3.600 | 0.00 | 29.63 | 11.31 | 0.00 | 0.00 |
| get-hot | 1235 | 0.733 | 1.285 | 1.630 | 100.00 | 34.05 | 11.39 | 0.00 | 0.00 |
| get-miss | 1212 | 0.735 | 1.319 | 1.855 | 0.00 | 28.01 | 11.40 | 0.00 | 0.00 |
| set | 951 | 0.972 | 1.554 | 2.174 | unavailable | 30.30 | 11.68 | 0.00 | 0.07 |
| ttl-set | 1509 | 0.584 | 1.036 | 1.455 | unavailable | 35.94 | 11.85 | 0.00 | 0.16 |
| mset-10 | 1121 | 0.788 | 1.425 | 1.841 | unavailable | 16.47 | 12.16 | 0.00 | 0.24 |
| mget-10 | 1167 | 0.698 | 1.539 | 2.608 | unavailable | 8.41 | 12.32 | 0.00 | 0.00 |
| mset-100 | 439 | 2.183 | 3.440 | 4.444 | unavailable | 57.24 | 13.61 | 0.00 | 1.29 |
| mget-100 | 687 | 1.345 | 2.188 | 2.349 | unavailable | 43.53 | 13.46 | 0.00 | 0.00 |
| scan-page-100 | 369 | 2.537 | 4.164 | 4.838 | unavailable | 29.90 | 13.56 | 0.00 | 0.00 |
| mixed-8-clients | 2727 | 2.671 | 5.403 | 7.640 | 100.00 | 53.75 | 14.42 | 0.00 | 0.03 |
| reconnect-get | 92 | 10.195 | 14.803 | 19.075 | 100.00 | 7.71 | 14.44 | 0.00 | 0.00 |

## Throughput gate

29 of 36 comparison rows met or exceeded the Node result. All measurements in results.json were retained, including slower rows.

The benchmark follow-up is tracked in [Phase 14.0](../project-phases/phases/phase-14-release.md) before release packaging.

Rows below the Node throughput:
- rust-cache0-bloom0 / node-cache0-bloom0, get-miss: 0.99x
- rust-cache0-bloom0 / node-cache0-bloom0, set: 0.76x
- rust-cache0-bloom0 / node-cache0-bloom0, ttl-set: 0.77x
- rust-cache0-bloom0 / node-cache0-bloom0, mget-10: 0.78x
- rust-cache0-bloom0 / node-cache0-bloom0, scan-page-100: 0.61x
- rust-cache0-bloom0 / node-cache0-bloom0, mixed-8-clients: 0.99x
- rust-cache0-bloom0 / node-cache0-bloom0, reconnect-get: 0.78x

Reproduce with `cargo build --release --manifest-path engine/Cargo.toml -p ssdb-server --offline`, `python benchmarks/run.py`, and `python benchmarks/report.py`. Set SSDB_TEST_NODE20 to a Node runtime matching the 0.5 native dependencies.
