# Phase 18, old and new engine side by side (home PC, 2026-12-24)

Interim result for 18.4–18.10; 18.11 writes the final comparison. `old` is the engine before Phase 18,
`new` is commit `f4ab507` with its defaults, `bloom` adds `--bloom-bits-per-key 10`. i5-8265U (4 cores), 16 GB,
Windows 10, data on an SSD, load generator on the same computer. `benchmarks/ab/run.py`, 3 runs, engines taking
turns; medians, spread is (max - min) / median. Every reply was checked. Rows with a spread above about 30%,
mostly one gRPC connection, are only a rough guide.

`async` durability:

| Protocol | Workload | Conns | old ops/s | spread | p50 ms | p99 ms | CPU µs/op | new ops/s | spread | p50 ms | p99 ms | CPU µs/op | bloom ops/s | spread | p50 ms | p99 ms | CPU µs/op | new / old | bloom / old |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| grpc | get-hot | 1 | 1,672 | 69% | 0.270 | 12.521 | 266.8 | 6,378 | 42% | 0.144 | 0.323 | 141.2 | 6,667 | 14% | 0.140 | 0.228 | 137.9 | 3.82x | 3.99x |
| grpc | get-hot | 64 | 15,253 | 11% | 3.759 | 14.608 | 242.2 | 19,512 | 13% | 2.650 | 15.496 | 195.7 | 20,924 | 7% | 2.591 | 11.735 | 198.2 | 1.28x | 1.37x |
| grpc | get-missing | 1 | 2,424 | 104% | 0.229 | 1.361 | 245.1 | 5,514 | 12% | 0.137 | 0.630 | 122.4 | 5,911 | 14% | 0.135 | 0.450 | 121.2 | 2.27x | 2.44x |
| grpc | get-missing | 64 | 14,594 | 10% | 4.037 | 14.467 | 251.3 | 21,688 | 10% | 2.585 | 10.975 | 196.0 | 21,649 | 4% | 2.535 | 11.034 | 187.1 | 1.49x | 1.48x |
| grpc | mget-10 | 1 | 1,263 | 133% | 0.386 | 13.835 | 353.6 | 3,158 | 26% | 0.211 | 1.093 | 228.2 | 4,193 | 25% | 0.223 | 0.418 | 225.5 | 2.50x | 3.32x |
| grpc | mget-10 | 64 | 9,181 | 17% | 5.452 | 27.630 | 509.6 | 12,145 | 5% | 4.340 | 21.533 | 407.0 | 11,515 | 19% | 4.571 | 21.923 | 414.9 | 1.32x | 1.25x |
| grpc | set | 1 | 2,576 | 65% | 0.266 | 1.357 | 262.4 | 5,894 | 49% | 0.156 | 0.324 | 142.2 | 4,419 | 25% | 0.164 | 0.445 | 148.4 | 2.29x | 1.72x |
| grpc | set | 64 | 14,919 | 4% | 3.756 | 17.040 | 275.1 | 16,237 | 17% | 3.218 | 17.219 | 238.6 | 18,308 | 6% | 3.007 | 13.137 | 242.7 | 1.09x | 1.23x |
| grpc | mix | 1 | 2,514 | 32% | 0.260 | 1.370 | 288.9 | 3,888 | 11% | 0.156 | 1.026 | 146.9 | 3,844 | 11% | 0.168 | 0.953 | 144.0 | 1.55x | 1.53x |
| grpc | mix | 64 | 14,172 | 6% | 3.769 | 18.662 | 285.3 | 19,131 | 20% | 2.802 | 14.590 | 219.2 | 17,952 | 9% | 2.951 | 14.067 | 227.7 | 1.35x | 1.27x |
| resp | get-hot | 1 | 6,106 | 4% | 0.152 | 0.271 | 170.1 | 13,900 | 15% | 0.062 | 0.159 | 57.2 | 13,594 | 18% | 0.064 | 0.153 | 59.8 | 2.28x | 2.23x |
| resp | get-hot | 64 | 10,175 | 6% | 6.093 | 8.749 | 196.8 | 52,984 | 5% | 0.993 | 9.275 | 72.5 | 51,975 | 5% | 0.974 | 9.203 | 72.5 | 5.21x | 5.11x |
| resp | get-missing | 1 | 6,294 | 5% | 0.148 | 0.274 | 161.3 | 15,379 | 13% | 0.055 | 0.162 | 58.6 | 14,152 | 5% | 0.059 | 0.159 | 57.6 | 2.44x | 2.25x |
| resp | get-missing | 64 | 10,297 | 13% | 6.187 | 7.807 | 194.8 | 43,778 | 30% | 1.227 | 4.693 | 82.9 | 51,989 | 10% | 1.141 | 2.959 | 76.3 | 4.25x | 5.05x |
| resp | mget-10 | 1 | 3,967 | 11% | 0.244 | 0.436 | 227.1 | 5,515 | 37% | 0.176 | 0.288 | 143.8 | 5,328 | 24% | 0.178 | 0.344 | 158.7 | 1.39x | 1.34x |
| resp | mget-10 | 64 | 5,824 | 7% | 10.836 | 14.587 | 293.0 | 14,804 | 10% | 1.811 | 37.466 | 362.7 | 15,188 | 35% | 1.724 | 39.619 | 320.4 | 2.54x | 2.61x |
| resp | set | 1 | 5,772 | 7% | 0.156 | 0.304 | 184.7 | 12,025 | 14% | 0.076 | 0.178 | 66.7 | 12,822 | 10% | 0.071 | 0.164 | 68.0 | 2.08x | 2.22x |
| resp | set | 64 | 8,781 | 7% | 7.025 | 9.932 | 204.9 | 39,437 | 4% | 1.363 | 7.817 | 133.0 | 37,881 | 14% | 1.442 | 8.643 | 141.5 | 4.49x | 4.31x |
| resp | mix | 1 | 5,792 | 4% | 0.158 | 0.303 | 180.8 | 12,435 | 15% | 0.072 | 0.171 | 73.2 | 12,392 | 19% | 0.071 | 0.191 | 76.4 | 2.15x | 2.14x |
| resp | mix | 64 | 9,724 | 5% | 6.446 | 8.668 | 201.4 | 43,392 | 14% | 1.121 | 12.361 | 98.5 | 47,271 | 10% | 1.121 | 9.577 | 94.5 | 4.46x | 4.86x |

`sync` durability:

| Protocol | Workload | Conns | old ops/s | spread | p50 ms | p99 ms | CPU µs/op | new ops/s | spread | p50 ms | p99 ms | CPU µs/op | new / old |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| grpc | set | 1 | 505 | 3% | 1.842 | 10.587 | 598.1 | 509 | 31% | 1.843 | 2.614 | 744.0 | 1.01x |
| grpc | set | 8 | 3,003 | 12% | 2.405 | 5.088 | 385.8 | 2,695 | 9% | 2.948 | 4.130 | 573.7 | 0.90x |
| grpc | set | 64 | 14,010 | 20% | 4.244 | 10.308 | 291.9 | 16,700 | 5% | 3.586 | 8.028 | 244.9 | 1.19x |
| resp | set | 1 | 611 | 4% | 1.640 | 2.338 | 676.3 | 591 | 3% | 1.664 | 2.276 | 622.0 | 0.97x |
| resp | set | 8 | 627 | 15% | 12.957 | 16.348 | 958.2 | 2,798 | 18% | 2.825 | 4.052 | 390.1 | 4.46x |
| resp | set | 64 | 596 | 7% | 101.166 | 117.329 | 982.1 | 16,911 | 6% | 3.552 | 8.244 | 219.8 | 28.36x |

## Whole-key operations on a hash with 100,000 fields

`cargo run --release -p ssdb-core --example layers large`, one run.

| Operation | Old ms | New ms | Old peak heap | New peak heap |
|---|---:|---:|---:|---:|
| `type` | 68.1 | 0.08 | 18.5 MiB | 2 KiB |
| `ttl` | 257.6 | 0.05 | 22.3 MiB | 3 KiB |
| `ttl`, fields expiring | 258.4 | 102.7 | 23.1 MiB | 94 KiB |
| `expire` | 5,121 | 491 | 18.5 MiB | 336 KiB |
| `persist` | 6,110 | 540 | 19.3 MiB | 336 KiB |
| `del` | 5,695 | 324 | 18.5 MiB | 229 KiB |

## The same number of requests per second

Redis protocol, 64 connections, `--rate`, `async`, 3 runs of 2 s. Flooded, the new engine does 3–5x the work and
keeps all 4 cores busy together with the load generator, which is where the long p99 of `MGET` and the mix above
comes from.

| Workload | Requests/s | Old p50 / p99 ms | New p50 / p99 ms | Old / new CPU µs per op |
|---|---:|---:|---:|---:|
| `MGET` of 10 | 4,469 | 0.325 / 0.929 | 0.303 / 0.605 | 97 / 46 |
| mix | 6,969 | 0.257 / 0.928 | 0.167 / 0.338 | 48 / 30 |
| `GET`, hot keys | 6,968 | 0.235 / 0.814 | 0.162 / 0.750 | 55 / 45 |
| `SET` | 6,968 | 0.294 / 5.599 | 0.171 / 0.360 | 73 / 21 |

Measured again for step 14.0 on `20ccaff` (`pread`, Bloom filters on by default) against `ccec493`, the engine
before Phase 18. Windows, a desktop in normal use, so compare the columns and not the two tables. 3 runs, `SET` 9:

| Workload | Requests/s | Old p50 / p99 ms | New p50 / p99 ms | Old / new CPU µs per op |
|---|---:|---:|---:|---:|
| `MGET` of 10 | 4,469 | 0.464 / 37.046 | 0.282 / 1.255 | 165 / 77 |
| mix | 6,968 | 0.246 / 0.849 | 0.175 / 0.927 | 58 / 23 |
| `GET`, hot keys | 6,968 | 0.256 / 1.278 | 0.139 / 0.357 | 48 / 24 |
| `SET`, 9 runs | 6,968 | 0.502 / 13.121 | 0.327 / 2.899 | 130 / 64 |
| `SET`, 9 runs, Bloom filters off | 6,968 | | 0.266 / 2.874 | – / 48 |

`SET` was first measured with 3 runs, where the new engine's p99 was the worse one (3.889 against 0.849 ms). The
nine runs, which vary from 0.89 to 11.31 ms (new) and 2.87 to 41.96 ms (old), replace it.

## In place or on the thread pool

Data in memory, 64 connections: in place is 1.03–1.37x faster than always using the pool. Letting all threads, or
all but one, run calls in place gains nothing outside the spread over half of them.

## Data larger than RAM

617 MiB that does not compress, container limited to 160 MiB, Linux in WSL 2, Redis protocol, 3 runs; median ops/s
(lowest–highest), then p99.

| Workload | In place | Pool | In place, Bloom 10 bits |
|---|---:|---:|---:|
| `GET`, 1 connection | 366 (365–392), 4.3 ms | 352 (339–354), 4.6 ms | 354 (324–355), 4.7 ms |
| `GET`, 64 connections | 806 (311–883), 661 ms | 1,434 (1,369–1,536), 109 ms | 1,446 (1,436–1,500), 121 ms |
| missing key, 64 connections | 835 (696–1,122), 461 ms | 695 (295–1,258), 650 ms | 1,911 (1,312–1,999), 98 ms |
| hot `GET` beside 64 disk readers | 3,457 (1,539–3,624), 1.2 ms | 2,236 (1,506–3,085), 5.0 ms | 2,710 (1,234–3,331), 2.1 ms |

Every `GET` read about 1 MiB from disk for a 1 KB value. LevelDB maps table files into memory
(`util/env_posix.cc`) without `MADV_RANDOM`, and read-ahead is 8 MiB on this system: the likely cause, not yet tested.

## Tried and taken back

`MGET` without key locks (one snapshot is enough): 2.65x of the old engine against 3.05x with the locks, no gain.

## Reading table files: mapped or `pread` (step 18.4)

The likely cause above is confirmed. Same data and machine, Bloom 10 bits, calls in place, 3 runs; median ops/s
(lowest–highest), p99. Compare columns here only: "Mapped" is itself faster than in the table above, whose runs
had other settings.

| 160 MiB container | Mapped (LevelDB's way) | Mapped, `MADV_RANDOM` | `pread` |
|---|---:|---:|---:|
| `GET`, 1 connection | 129 (112–275), 44.9 ms | 1,072 (933–1,265), 4.8 ms | 828 (255–836), 16.5 ms |
| `GET`, 64 connections | 4,090 (1,059–7,058), 92.9 ms | 21,664 (21,451–22,319), 9.4 ms | 20,826 (16,118–23,470), 10.6 ms |
| `SET`, 64 connections | 9,269 (4,904–18,139), 29.7 ms | 4,965 (573–12,097), 8.6 ms | 15,648 (13,977–16,031), 10.1 ms |
| KiB read from disk per `GET`, 1 connection | 633 | 22 | 44 |

With 2 GiB, where everything fits in RAM, `pread` and mapped files are equal within the spread: `GET` 5,383 and
5,450/s with 1 connection, 38,255 and 38,390/s with 64; `SET` 21,299 and 21,802/s.

**Decision: `pread`.** Its reads match `MADV_RANDOM` with 64 connections (with 1, the runs vary too much to tell),
compactions keep read-ahead, and LevelDB needs no patch. With it, in place against the pool in 160 MiB:

| 160 MiB container, `pread` | In place | Pool |
|---|---:|---:|
| `GET`, 1 connection | 1,839 (1,306–2,221), 3.3 ms | 1,379 (1,062–1,692), 5.6 ms |
| `GET`, 64 connections | 20,011 (18,362–20,872), 12.4 ms | 17,867 (15,304–21,393), 14.6 ms |
| `SET`, 64 connections | 14,700 (8,505–15,068), 10.4 ms | 14,695 (11,338–15,166), 10.1 ms |
| hot `GET` beside 64 disk readers | 903 (654–2,520), 5.2 ms | 803 (779–809), 4.6 ms |

In place is never slower outside the spread, so it stays.

## Writes per fsync (step 18.9)

`sync` durability, `SET`, 100-byte values, fsync calls counted with `strace` in a Linux container (which slows the
engine, so the speeds are not comparable with the other tables). 3 runs of 2 s.

| Protocol | Connections | Writes/s | Writes per fsync |
|---|---:|---:|---|
| Redis | 1 | 137 | 1.0, 1.0, 1.0 |
| Redis | 8 | 740 | 3.5, 3.6, 3.7 |
| Redis | 64 | 3,785 | 12.2, 12.4, 12.4 |
| gRPC | 1 | 154 | 1.0, 1.0, 1.0 |
| gRPC | 8 | 877 | 3.7, 3.7, 3.6 |
| gRPC | 64 | 2,539 | 11.9, 11.8, 10.9 |

LevelDB's own grouping works, so the engine gets no write queue.

## Still open

- 18.7: over gRPC and HTTP, a hash read during `del` or `expire` of a very large hash can still see part of it, as
  before Phase 18. The time it lasts fell from about 5 s to 0.3–0.5 s. Redis clients never see it.
