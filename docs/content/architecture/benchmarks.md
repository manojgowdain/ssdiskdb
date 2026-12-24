---
title: "SSDiskDB Benchmarks: How Fast Is the Rust Engine?"
description: "Measured speed of the SSDiskDB 1.0 Rust engine: about 52,000 reads and 38,000 writes a second on a laptop, compared with 0.5, with latency, memory and method."
keywords: ["SSDiskDB benchmark","how fast is SSDiskDB","Rust LevelDB benchmark","SSDiskDB vs 0.5 performance","SSDiskDB latency","key-value database benchmark"]
slug: /architecture/benchmarks/
sidebar_position: 2
---

On a four-core laptop, the SSDiskDB 1.0 engine answers about **52,000 reads** or **38,000 writes a second** over the Redis protocol with 64 connections. With one connection, a typical read takes **0.06 ms**.

:::note About these numbers
They come from an Intel i5-8265U laptop (4 cores, 16 GB RAM, SSD) running Windows 10 in normal use, December 2026. The program that sends the requests ran on the same machine and shared its processor. Your server will give other numbers; [measure your own workload](#run). We have not measured SSDiskDB against Redis here.
:::

## Many connections {#throughput}

Requests a second, sent as fast as possible. 64-byte values already in memory, `async` writes, Bloom filters on, median of three runs.

| Operation | Redis protocol, 1 connection | Redis protocol, 64 connections | gRPC, 1 connection | gRPC, 64 connections |
| --- | ---: | ---: | ---: | ---: |
| `GET` | 13,594 | 51,975 | 6,667 | 20,924 |
| `GET`, missing key | 14,152 | 51,989 | 5,911 | 21,649 |
| `SET` | 12,822 | 37,881 | 4,419 | 18,308 |
| `MGET` of 10 keys | 5,328 | 15,188 | 4,193 | 11,515 |
| Mixed: 60% hot reads, 20% writes | 12,392 | 47,271 | 3,844 | 17,952 |

With one connection each request waits for the answer to the one before, so the round trip sets the limit, not the engine.

## Compared with 0.5 {#compared}

The same 0.x Node.js client over gRPC talks to both engines, one request after another. The client's own work is included, which hides part of the difference. The ratio is the median of three runs.

| Operation | 0.5 (Node.js), ops/s | 1.0 (Rust), ops/s | Faster |
| --- | ---: | ---: | ---: |
| Read, first time after a restart | 691 | 1,563 | 2.19x |
| Read, hot key | 932 | 1,707 | 1.83x |
| Read, missing key | 948 | 1,906 | 1.93x |
| Write | 823 | 1,521 | 2.02x |
| Write with expiry | 778 | 1,294 | 1.73x |
| Write 100 keys at once | 264 | 582 | 2.21x |
| Read 100 keys at once | 436 | 714 | 1.64x |
| Scan a page of 100 | 283 | 416 | 1.26x |
| Mixed, 8 clients | 1,391 | 2,359 | 1.59x |
| Connect, read once, disconnect | 99 | 111 | 1.12x |

The 1.0 engine was ahead in all 36 comparisons we ran, and used **16 MiB** of memory at the end, against 103 MiB.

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
python benchmarks/parity.py          # 0.5 and 1.0 side by side, three runs
python benchmarks/parity_report.py
```

Every answer is checked, not just counted. The full results, with the spread of each run and the cases where a change did not help, are in [`benchmarks/`](https://github.com/manojgowdain/ssdiskdb/tree/main/benchmarks).

## Related documentation {#related}

- [SSDiskDB 1.0](/ssdiskdb-1-0/)
- [Performance and settings](/performance/)
- [In-memory cache](/features/in-memory-cache/)
- [Limitations](/architecture/limitations/)
