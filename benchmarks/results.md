# Rust engine and Node 0.5 side by side (step 14.0)

Measured 2026-12-24 on Windows-10-10.0.19045-SP0, Intel(R) Core(TM) i5-8265U CPU @ 1.60GHz, 8 logical cores, 15.88 GiB RAM, Node v20.20.2. Same client (the 0.x Node client over loopback gRPC), same operations, `async` writes, 8 MiB LevelDB block cache and 4 MiB write buffer on both sides.

Each of the 3 runs starts all five engines on new folders, seeds 1000 records, restarts them and checks a known record. Every operation is then cut into ten slices and the engines take turns, so other programs on the machine slow every engine alike; it was a desktop in normal use. Every reply is checked. `cacheN` is the number of records in the value cache (0 is off), `bloomN` the Bloom filter bits per key. The throughput and latency include the client's own work, which is why `reconnect-get` (connect, one `GET`, close) is close to even.

The step 6.20 ratios come from one run that measured one engine after the other; its data is in `results.json`.

## rust-cache0-bloom0 against node-cache0-bloom0

| Operation | Node ops/s | Rust ops/s | Rust / Node | Each run | Step 6.20 | Node p99 ms | Rust p99 ms | Node CPU µs/op | Rust CPU µs/op |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|
| get-reopened | 718 | 1371 | 1.97x | 1.91, 2.13, 1.97 | 1.34x | 2.97 | 1.97 | 1281 | 188 |
| get-hot | 870 | 1654 | 1.90x | 1.90, 2.12, 1.82 | 1.07x | 2.90 | 1.38 | 1156 | 219 |
| get-miss | 1013 | 1746 | 1.72x | 1.82, 1.72, 1.72 | 0.99x | 2.64 | 1.97 | 688 | 141 |
| set | 878 | 1343 | 1.44x | 1.82, 1.43, 1.44 | 0.76x | 2.36 | 1.64 | 938 | 219 |
| ttl-set | 760 | 1516 | 2.00x | 2.00, 1.81, 2.05 | 0.77x | 3.26 | 1.68 | 1125 | 266 |
| mset-10 | 575 | 1252 | 2.05x | 2.18, 2.05, 1.16 | 1.15x | 3.87 | 1.81 | 1484 | 234 |
| mget-10 | 699 | 1395 | 1.94x | 2.00, 1.94, 1.28 | 0.78x | 3.61 | 2.24 | 1328 | 234 |
| mset-100 | 262 | 567 | 2.17x | 2.17, 2.19, 1.86 | 1.07x | 7.70 | 2.89 | 3906 | 1094 |
| mget-100 | 391 | 740 | 1.71x | 1.89, 1.71, 1.57 | 1.01x | 5.22 | 3.46 | 2188 | 781 |
| scan-page-100 | 256 | 372 | 1.45x | 1.45, 1.49, 1.28 | 0.61x | 12.11 | 4.17 | 3594 | 1797 |
| mixed-8-clients | 1365 | 2027 | 1.48x | 1.47, 1.48, 1.83 | 0.99x | 19.23 | 19.47 | 508 | 320 |
| reconnect-get | 99 | 105 | 1.05x | 1.11, 1.02, 1.05 | 0.78x | 17.93 | 18.11 | 1719 | 625 |

## rust-cache4096-bloom0 against node-cache4096-bloom0

| Operation | Node ops/s | Rust ops/s | Rust / Node | Each run | Step 6.20 | Node p99 ms | Rust p99 ms | Node CPU µs/op | Rust CPU µs/op |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|
| get-reopened | 691 | 1508 | 2.11x | 2.11, 2.29, 1.91 | 1.77x | 3.41 | 1.61 | 1328 | 266 |
| get-hot | 932 | 1750 | 1.83x | 1.88, 1.83, 1.64 | 1.84x | 2.58 | 1.20 | 797 | 234 |
| get-miss | 948 | 1655 | 1.85x | 1.85, 1.74, 1.87 | 1.25x | 3.25 | 1.66 | 859 | 234 |
| set | 823 | 1723 | 2.06x | 1.92, 2.10, 2.06 | 1.93x | 3.30 | 1.61 | 891 | 266 |
| ttl-set | 778 | 1456 | 1.99x | 1.87, 2.33, 1.99 | 2.20x | 3.37 | 2.09 | 1062 | 281 |
| mset-10 | 585 | 1148 | 1.96x | 1.96, 1.97, 1.89 | 1.82x | 4.18 | 2.32 | 1875 | 469 |
| mget-10 | 708 | 1400 | 1.98x | 1.98, 2.00, 1.85 | 1.74x | 3.94 | 1.23 | 859 | 391 |
| mset-100 | 264 | 594 | 2.25x | 2.25, 2.09, 2.25 | 3.60x | 6.69 | 2.88 | 3906 | 1328 |
| mget-100 | 436 | 692 | 1.53x | 1.70, 1.49, 1.53 | 3.15x | 3.78 | 3.64 | 2344 | 781 |
| scan-page-100 | 283 | 386 | 1.36x | 1.36, 1.22, 1.40 | 2.62x | 6.30 | 4.08 | 3047 | 1719 |
| mixed-8-clients | 1391 | 2482 | 1.69x | 1.63, 1.69, 1.78 | 2.34x | 15.40 | 9.93 | 531 | 211 |
| reconnect-get | 99 | 102 | 1.03x | 1.03, 1.02, 1.15 | 1.28x | 23.32 | 18.89 | 1133 | 586 |

## rust-cache4096-bloom10 against node-cache4096-bloom0

| Operation | Node ops/s | Rust ops/s | Rust / Node | Each run | Step 6.20 | Node p99 ms | Rust p99 ms | Node CPU µs/op | Rust CPU µs/op |
|---|---:|---:|---:|---|---:|---:|---:|---:|---:|
| get-reopened | 691 | 1563 | 2.19x | 2.19, 2.28, 1.81 | 1.86x | 3.41 | 1.71 | 1328 | 234 |
| get-hot | 932 | 1707 | 1.83x | 1.83, 1.89, 1.53 | 2.31x | 2.58 | 1.45 | 797 | 188 |
| get-miss | 948 | 1906 | 1.93x | 1.93, 2.01, 1.69 | 1.19x | 3.25 | 1.60 | 859 | 203 |
| set | 823 | 1521 | 2.02x | 1.67, 2.02, 2.05 | 1.29x | 3.30 | 2.01 | 891 | 188 |
| ttl-set | 778 | 1294 | 1.73x | 1.66, 2.33, 1.73 | 2.80x | 3.37 | 2.17 | 1062 | 172 |
| mset-10 | 585 | 1111 | 1.91x | 1.90, 2.13, 1.91 | 2.99x | 4.18 | 2.16 | 1875 | 391 |
| mget-10 | 708 | 1357 | 1.94x | 1.92, 1.94, 1.95 | 2.71x | 3.94 | 2.50 | 859 | 234 |
| mset-100 | 264 | 582 | 2.21x | 2.21, 2.23, 2.09 | 3.24x | 6.69 | 3.32 | 3906 | 1328 |
| mget-100 | 436 | 714 | 1.64x | 1.64, 1.74, 1.53 | 3.10x | 3.78 | 3.78 | 2344 | 781 |
| scan-page-100 | 283 | 416 | 1.26x | 1.47, 1.19, 1.26 | 2.29x | 6.30 | 3.74 | 3047 | 1953 |
| mixed-8-clients | 1391 | 2359 | 1.59x | 1.48, 1.59, 1.75 | 2.20x | 15.40 | 13.55 | 531 | 227 |
| reconnect-get | 99 | 111 | 1.12x | 1.12, 1.20, 1.10 | 1.13x | 23.32 | 14.42 | 1133 | 586 |

Each value is the median of the runs. The ratio is the median of the ratios inside each run.

## Throughput gate

36 of 36 comparisons match or exceed Node 0.5.
No comparison was below Node in any run.

The engine before and after Phase 18 at the same request rate, p99 included: [results-phase-18-ab.md](results-phase-18-ab.md).

## Memory

Resident memory of the engine after the last operation, median of the runs:

- node-cache0-bloom0: 64 MiB
- rust-cache0-bloom0: 15 MiB
- node-cache4096-bloom0: 103 MiB
- rust-cache4096-bloom0: 16 MiB
- rust-cache4096-bloom10: 16 MiB

## Run it again

```
cargo build --release --locked --manifest-path engine/Cargo.toml -p ssdb-server
python benchmarks/parity.py          # three runs
python benchmarks/parity_report.py
```

It needs `engine/target/grpcurl` and `legacy/node-0.x/dist`. `SSDB_TEST_NODE20` names a Node that fits the 0.5 native modules.
