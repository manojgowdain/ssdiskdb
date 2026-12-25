---
title: "SSDiskDB 1.0: Rust Engine, Go Dashboard and CLI"
description: "What is new in SSDiskDB 1.0: a Rust engine on Google LevelDB, a Go dashboard and CLI, clients for five languages, how it is built and tested, and how to try it."
keywords: ["SSDiskDB 1.0","SSDiskDB Rust engine","Rust key-value database LevelDB","SSDiskDB Go dashboard","SSDiskDB tech stack","SSDiskDB 1.0 preview"]
slug: /ssdiskdb-1-0/
sidebar_position: 0
---

SSDiskDB 1.0 is a rewrite. The database engine is now written in **Rust** on top of Google LevelDB, the dashboard and the command line are written in **Go**, and there are clients for **Node.js, Python, Go, Rust and Java**. It opens the data folders, backups and API keys of 0.5 without converting them.

:::info 1.0 is a preview
The **1.0 server** can be tried with its public Docker image, but is not released, so do not move production data to it. The released server is **0.5** (`npm install @manojgowdain/ssdiskdb@0.5`). The Node.js, Python and Go clients are published as 1.0.0; Rust and Java are not published yet.
:::

## What changes from 0.5 {#changes}

| | 0.5 (released) | 1.0 (preview) |
| --- | --- | --- |
| Engine | TypeScript on Node.js | Rust, one program, no runtime to install |
| How you run it | Inside a Node.js process, or as a server | Always a server |
| Dashboard | Part of the Node.js process, port 8971 | Its own Go program, port 8970 |
| CLI | Node.js | One Go program; works with servers elsewhere through SSH or Docker |
| Official clients | Node.js; Python and Go over HTTP | Node.js, Python, Go, Rust and Java, over gRPC, HTTP or HTTPS |
| Memory | Cache off unless you set it | Cache on, within a limit it chooses (`--memory`) |
| Memory right after the start (Windows) | 62 MiB | 10 MiB |
| Speed with the same requests | | [Usually 1.4 to 5 times as many a second](/architecture/benchmarks/) |
| API keys | Stored in the settings file | Only a salted hash is stored |

**Embedded mode is gone.** Code that opens a folder inside a Node.js process must connect to a server instead. The [upgrade guide](/guides/upgrade-to-1-0/) covers this step by step.

## What it is built with {#stack}

| Part | Technology | Why |
| --- | --- | --- |
| Engine | Rust 2024, [Tokio](https://tokio.rs) | Many connections at once, no garbage collector pauses, memory safety |
| Storage | [Google LevelDB](https://github.com/google/leveldb) 1.23 with Snappy compression, through its official C API | Sorted keys, a write-ahead log and proven files; the same format 0.5 uses |
| HTTP API | axum, with TLS by rustls | One URL per operation, OpenAPI description |
| gRPC API | tonic | Typed, binary and one connection for many requests |
| Redis protocol | Our own RESP2 and RESP3 server | Redis libraries connect unchanged |
| Settings and API keys | SQLite | Kept apart from your data |
| Backups | gzip and AES-256-GCM | Verified before they replace anything |
| Dashboard | Go, with a React and TypeScript interface built into the program | One file to install |
| CLI | Go (Cobra) | One file, fast to start, for Linux, macOS and Windows |
| Tracing and metrics | OpenTelemetry and Prometheus | Works with the tools you have |

## How the parts fit together {#architecture}

```text
Your applications                                   You
Node.js, Python, Go, Rust, Java clients             browser  -> dashboard :8970 (Go, React)
any Redis library, curl, any HTTP client            terminal -> CLI ssdiskdb    (Go)
      | gRPC :8972  | HTTP :8971  | Redis :6379           | admin API :8973, this machine only
      v             v             v                       v
+----------------------------------------------------------------------+
| ssdiskdb-server (Rust)                                               |
| API keys and namespaces, commands, transactions, Pub/Sub, cache,     |
| expiry, backups, metrics                                             |
+----------------------------------------------------------------------+
| Google LevelDB  ->  SSD / NVMe                                       |
+----------------------------------------------------------------------+
```

- **Data lives on disk.** RAM only makes it faster, always within a limit. The data can be much larger than RAM.
- **Every application has its own namespace.** It signs in with a server ID and API key and sees only its own keys.
- **The admin API never leaves the machine.** The dashboard and CLI use it with a token that only the server's user can read.
- **The engine accepts connections from its own machine only** until you change that.

## Features {#features}

- **Data types:** [strings and counters](/features/strings/), [hashes](/features/hashes/) with a TTL per field, [lists](/features/lists/), [sets](/features/sets/), [sorted sets](/features/sorted-sets/), [JSON documents](/features/json/), [streams](/features/streams/), [geospatial sets](/features/geospatial/), [bitmaps](/features/bit-operations/) and distinct counters.
- **[Expiry](/features/ttl-expiration/)** in milliseconds on every type, stored on disk.
- **[Transactions](/features/transactions/):** all-or-nothing batches with conditions, and compare-and-set.
- **Building blocks:** [job queues](/features/job-queues/), [locks](/features/locks/) and [rate limits](/features/rate-limiting/) as ready-made operations.
- **Messaging:** [Pub/Sub](/features/publish-subscribe/) with patterns and request/reply, blocking reads, and streams with consumer groups.
- **[Cache](/features/in-memory-cache/):** LRU or LFU, limits by entries and bytes, and Bloom filters that skip the disk for missing keys.
- **[Backups](/features/backup-restore/):** while serving traffic, encrypted, on a schedule, with copies in [S3-compatible storage](/guides/backup-to-s3/).
- **[Redis compatibility](/resp/):** most commands, `WATCH`/`MULTI`/`EXEC` and a [migration tool](/guides/migrate-from-redis/). No Lua scripts.
- **Security:** hashed API keys with permissions, key patterns and request limits, TLS on every protocol, and dashboard roles.
- **Operations:** health and integrity checks, repair, read-only mode, latency percentiles, Prometheus metrics and OpenTelemetry traces.

New in the CLI: [`setup`, `doctor`, `dashboard` and contexts](/cli/#preview).

## How it is built and tested {#testing}

- **One contract.** The HTTP and gRPC interfaces and their error messages are fixed in the repository, and every client is tested against them with the same cross-language suites.
- **Checked against 0.5.** The engine reads folders, dumps and backups written by 0.5, and is compared with it operation by operation.
- **Crash tests.** The storage layer is killed while writing and must come back with everything it had confirmed.
- **The whole project in one run.** Playwright starts the engine and dashboard and runs the API, browser, client and CLI tests in CI.

The source, plan and progress are public on [GitHub](https://github.com/manojgowdain/ssdiskdb).

## Try the preview {#try}

```bash
curl -fsSLO https://raw.githubusercontent.com/manojgowdain/ssdiskdb/main/docker/docker-compose.yml
docker compose up -d
docker compose logs        # shows the one-time setup token of the dashboard
```

Open `http://localhost:8970`, create the admin account with that token, and add your application under **Servers**. The [1.0 install guide](/guides/install-1-0/) explains every way to run it.

## What it does not do {#limits}

It runs on one machine: no replication, failover or clustering. Lists, sets, streams and JSON documents are rewritten whole on every change, so keep them small. See all [limitations](/architecture/limitations/).

## Related documentation {#related}

- [Benchmarks: how fast 1.0 is](/architecture/benchmarks/)
- [Install 1.0 and use it from your computer](/guides/install-1-0/)
- [Upgrade from 0.5 to 1.0](/guides/upgrade-to-1-0/)
- [Architecture](/architecture/)
