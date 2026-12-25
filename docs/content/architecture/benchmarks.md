---
title: "SSDiskDB Benchmarks: How Fast Is the Rust Engine?"
description: "Measured speed of the SSDiskDB 1.0 Rust engine: about 47,000 reads and 35,000 writes a second on a laptop, compared with 0.5 on Windows and Linux, with latency and memory."
keywords: ["SSDiskDB benchmark","how fast is SSDiskDB","Rust LevelDB benchmark","SSDiskDB vs 0.5 performance","SSDiskDB latency","key-value database benchmark"]
slug: /architecture/benchmarks/
sidebar_position: 2
---

On a four-core laptop, the SSDiskDB 1.0 engine answers about **47,000 reads** or **35,000 writes a second** over the Redis protocol with 64 connections. With one connection, a typical read takes **0.08 ms**. With the same requests, it usually answers **1.4 to 5 times** as many as version 0.5; [one kind of request was slower](#windows).

:::note About these numbers
They come from an Intel i5-8265U laptop (4 cores, 16 GB RAM, SSD) running Windows 10 in normal use, December 2026. The Linux numbers come from a Docker container on the same laptop. The program that sends the requests ran on the same machine and shared its processor. Your server will give other numbers; [measure your own workload](#run). We have not measured SSDiskDB against Redis here.
:::

## Compared with 0.5 {#compared}

Both servers ran on the same computer with their own default settings, took turns, and got the same requests from the same program. Every answer was checked. Each number is the median of three runs.

<!-- results -->

### Windows {#windows}

Intel Core i5-8265U CPU @ 1.60GHz, 8 logical cores, 15.9 GiB of RAM, 2026-12-25. 1.0 answered more requests a second in 64 of 66 measurements.

![Requests a second of SSDiskDB 0.5 and 1.0 on Windows, Redis protocol, 64 connections; the numbers are in the table below](/images/benchmarks/windows.svg)

**Redis protocol**, requests a second:

| Operation | 0.5, 1 connection | 1.0, 1 connection | Faster | 0.5, 64 connections | 1.0, 64 connections | Faster |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GET, large folder | 6,946 | 11,165 | 1.60x | 14,887 | 32,135 | 2.42x |
| GET, hot key | 7,746 | 11,087 | 1.39x | 15,633 | 47,576 | 3.00x |
| GET, missing key | 7,712 | 11,170 | 1.45x | 16,084 | 40,964 | 2.55x |
| SET | 6,025 | 8,715 | 1.65x | 12,386 | 35,230 | 2.88x |
| SET with expiry | 4,438 | 9,198 | 2.07x | 9,698 | 32,083 | 3.42x |
| MGET 10 keys | 3,588 | 4,273 | 1.36x | 7,404 | 15,191 | 1.96x |
| MGET 100 keys | 852 | 747 | 0.83x | 1,441 | 1,549 | 1.05x |
| MSET 10 keys | 2,478 | 5,054 | 2.13x | 3,501 | 14,556 | 4.16x |
| MSET 100 keys | 486 | 900 | 1.91x | 562 | 1,567 | 2.74x |
| Scan a page of 100 | 911 | 1,601 | 1.91x | 2,016 | 2,113 | 1.10x |
| Mixed | 6,460 | 10,011 | 1.52x | 12,583 | 34,853 | 2.61x |

**gRPC**, requests a second:

| Operation | 0.5, 1 connection | 1.0, 1 connection | Faster | 0.5, 64 connections | 1.0, 64 connections | Faster |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GET, large folder | 1,301 | 4,375 | 3.79x | 3,296 | 14,800 | 4.49x |
| GET, hot key | 1,791 | 4,822 | 2.48x | 3,550 | 17,038 | 4.75x |
| GET, missing key | 1,974 | 4,483 | 2.23x | 3,375 | 17,421 | 5.16x |
| SET | 1,686 | 4,866 | 2.89x | 3,312 | 15,049 | 4.82x |
| SET with expiry | 1,567 | 4,713 | 2.93x | 2,929 | 14,879 | 4.90x |
| MGET 10 keys | 1,474 | 3,390 | 2.70x | 2,687 | 10,257 | 3.82x |
| MGET 100 keys | 641 | 898 | 1.40x | 894 | 1,756 | 1.98x |
| MSET 10 keys | 1,151 | 3,094 | 2.69x | 1,897 | 8,491 | 4.51x |
| MSET 100 keys | 357 | 644 | 1.81x | 456 | 1,808 | 4.02x |
| Scan a page of 100 | 575 | 900 | 1.49x | 873 | 2,586 | 2.86x |
| Mixed | 1,672 | 4,235 | 2.38x | 3,286 | 14,532 | 4.63x |

| | 0.5 (Node.js) | 1.0 (Rust) |
| --- | ---: | ---: |
| Start with the full folder | 432 ms | 220 ms |
| Folder on disk | 202 MiB | 221 MiB |
| Memory after the start | 62 MiB | 10 MiB |
| Memory at the end | 143 MiB | 293 MiB |

**Slower in 1.0:** MGET 100 keys, Redis protocol, 1 connection (0.83x); MGET 100 keys, Redis protocol, 8 connections (0.83x).

**Slowest 1% of requests.** In 6 of 66 measurements the slowest 1% took longer in 1.0:

| Measurement | 0.5, 99% within | 1.0, 99% within |
| --- | ---: | ---: |
| MSET 100 keys, Redis protocol, 64 connections | 136.3 ms | 523.3 ms |
| MGET 10 keys, Redis protocol, 64 connections | 11.6 ms | 43.9 ms |
| GET, large folder, Redis protocol, 64 connections | 6.7 ms | 14.7 ms |
| Scan a page of 100, gRPC, 64 connections | 94.6 ms | 129.7 ms |
| MGET 100 keys, Redis protocol, 1 connection | 2.4 ms | 2.8 ms |
| GET, missing key, Redis protocol, 64 connections | 5.8 ms | 6.6 ms |

### Linux {#linux}

Intel Core i5-8265U CPU @ 1.60GHz, 8 logical cores, 7.7 GiB of RAM, 2026-12-25. 1.0 answered more requests a second in 66 of 66 measurements.

![Requests a second of SSDiskDB 0.5 and 1.0 on Linux, Redis protocol, 64 connections; the numbers are in the table below](/images/benchmarks/linux.svg)

**Redis protocol**, requests a second:

| Operation | 0.5, 1 connection | 1.0, 1 connection | Faster | 0.5, 64 connections | 1.0, 64 connections | Faster |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GET, large folder | 3,422 | 5,267 | 1.80x | 11,655 | 42,479 | 4.10x |
| GET, hot key | 3,958 | 7,065 | 1.77x | 12,108 | 55,925 | 4.62x |
| GET, missing key | 4,111 | 7,199 | 1.75x | 12,842 | 61,171 | 5.36x |
| SET | 3,149 | 7,096 | 2.25x | 10,735 | 23,652 | 2.01x |
| SET with expiry | 2,890 | 5,740 | 2.16x | 9,753 | 22,042 | 2.46x |
| MGET 10 keys | 2,312 | 4,677 | 2.02x | 5,940 | 26,250 | 4.50x |
| MGET 100 keys | 931 | 1,269 | 1.36x | 1,494 | 2,152 | 1.45x |
| MSET 10 keys | 2,168 | 4,566 | 2.11x | 4,224 | 11,835 | 2.78x |
| MSET 100 keys | 598 | 955 | 1.36x | 920 | 1,409 | 1.43x |
| Scan a page of 100 | 596 | 1,377 | 2.66x | 1,324 | 2,096 | 1.44x |
| Mixed | 3,465 | 6,866 | 1.98x | 10,365 | 49,121 | 4.74x |

**gRPC**, requests a second:

| Operation | 0.5, 1 connection | 1.0, 1 connection | Faster | 0.5, 64 connections | 1.0, 64 connections | Faster |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GET, large folder | 1,022 | 3,043 | 2.77x | 3,127 | 17,205 | 6.57x |
| GET, hot key | 1,330 | 3,211 | 2.47x | 3,161 | 19,073 | 6.18x |
| GET, missing key | 1,021 | 2,415 | 2.29x | 2,701 | 20,544 | 6.57x |
| SET | 1,214 | 2,979 | 2.45x | 3,035 | 14,132 | 4.79x |
| SET with expiry | 1,134 | 2,912 | 2.33x | 3,030 | 13,833 | 4.57x |
| MGET 10 keys | 1,153 | 2,557 | 2.16x | 2,582 | 13,708 | 5.17x |
| MGET 100 keys | 573 | 1,047 | 1.74x | 854 | 1,568 | 1.95x |
| MSET 10 keys | 1,046 | 2,146 | 2.00x | 1,991 | 7,360 | 3.89x |
| MSET 100 keys | 442 | 661 | 1.50x | 723 | 1,546 | 2.33x |
| Scan a page of 100 | 482 | 768 | 1.59x | 896 | 3,410 | 3.81x |
| Mixed | 1,303 | 3,026 | 2.36x | 3,170 | 18,882 | 6.13x |

| | 0.5 (Node.js) | 1.0 (Rust) |
| --- | ---: | ---: |
| Start with the full folder | 335 ms | 126 ms |
| Folder on disk | 202 MiB | 219 MiB |
| Memory after the start | 80 MiB | 16 MiB |
| Memory at the end | 557 MiB | 262 MiB |

**Slowest 1% of requests.** In 2 of 66 measurements the slowest 1% took longer in 1.0:

| Measurement | 0.5, 99% within | 1.0, 99% within |
| --- | ---: | ---: |
| MSET 100 keys, Redis protocol, 64 connections | 115.0 ms | 613.6 ms |
| MSET 100 keys, gRPC, 64 connections | 139.0 ms | 320.1 ms |

<!-- /results -->

`GET`, `SET`, `MGET` and `MSET` are the names in the Redis protocol; over gRPC they are `get`, `set`, `mget` and `mset`. "Large folder" reads 1 KiB values at random out of 200,000. "Mixed" is 60% reads of hot keys, 20% writes, 10% reads of missing keys and 10% reads of ten keys. A call that reads or writes 100 keys counts as one request. A scan over the Redis protocol returns only the keys; over gRPC also the values.

**Memory.** 1.0 keeps hot data in RAM by default, up to a limit that it sets from the RAM of the machine; [`--memory`](/performance/#settings) changes it. 0.5 has no such limit: its memory depends on how Node.js behaves on that system.

## Writes that survive a power cut {#sync}

By default a write is confirmed before the disk has physically stored it. With `--durability sync` it is confirmed after. Clients that write at the same time share one disk sync:

| Connections | `SET` a second, `sync`, Redis protocol |
| ---: | ---: |
| 1 | 591 |
| 8 | 2,798 |
| 64 | 16,911 |

## Data larger than RAM {#larger-than-ram}

617 MiB of data in a Linux container limited to 160 MiB of memory, 64 connections: about **20,000 reads** and **14,700 writes a second**. 99% of the reads took less than 12.4 ms.

## How to get the best speed {#tips}

1. **Connect once and keep the connection.** Connecting and reading one key took 10.8 ms with the Node.js client over gRPC. Reading on the open connection took 0.7 ms.
2. **Ask for many keys at once.** 100 separate `get` calls took 45 ms with the Go client over gRPC, one `mget` of 100 keys took 1 ms.
3. **Send requests at the same time** instead of waiting for each answer.
4. **Put the application near the database.** On another machine, the network usually takes longer than the engine.
5. **Give it memory** with `--memory` when the same keys are read often. See [all settings](/performance/#settings).
6. **Use a hash instead of a large JSON document** when you change one field at a time.

## Run it yourself {#run}

```bash
git clone --recurse-submodules https://github.com/manojgowdain/ssdiskdb.git && cd ssdiskdb
cargo build --release --locked --manifest-path engine/Cargo.toml -p ssdb-server
(cd benchmarks/load && go build -o ../../engine/target/load-bench .)      # Windows: load-bench.exe
mkdir -p /tmp/ssdb05 && npm install --prefix /tmp/ssdb05 @manojgowdain/ssdiskdb@0.5
python benchmarks/load/versus.py --node-cli /tmp/ssdb05/node_modules/@manojgowdain/ssdiskdb/dist/cjs/cli/index.js
```

The full results, with 8 connections, latency, processor time and the spread of the runs, are in [`results-2.md`](https://github.com/manojgowdain/ssdiskdb/blob/main/benchmarks/results-2.md). The other measurements on this page are in [`benchmarks/`](https://github.com/manojgowdain/ssdiskdb/tree/main/benchmarks).

## Related documentation {#related}

- [SSDiskDB 1.0](/ssdiskdb-1-0/)
- [Performance and settings](/performance/)
- [In-memory cache](/features/in-memory-cache/)
- [Limitations](/architecture/limitations/)
