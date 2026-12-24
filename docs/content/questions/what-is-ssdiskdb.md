---
title: "What Is SSDiskDB? Disk-First Key-Value Database"
description: "SSDiskDB is a disk-first key-value database on LevelDB with persistent storage, intelligent caching, many data structures and Redis-compatible connectivity."
keywords: ["what is SSDiskDB","SSDiskDB database","disk-first key-value database","LevelDB database for Node.js","persistent storage intelligent caching","what engine does SSDiskDB use"]
slug: /questions/what-is-ssdiskdb/
sidebar_position: 1
---

**Persistent Storage. Intelligent Caching.** SSDiskDB is a disk-first key-value database built on LevelDB, offering persistent storage, intelligent caching, multiple data structures and Redis-compatible connectivity.

## How it works {#how-it-works}

Data lives in LevelDB on SSD/NVMe and survives restarts; an optional in-memory cache (LRU or LFU, bounded by entries and bytes) serves the hottest keys. You use it:

- **embedded** in a Node.js process with the native API (`new SSDiskDB("./data")`), in version 0.5 only;
- **as a server** (`ssdiskdb start`) reached over gRPC or HTTP RPC with per-application API keys, managed from a dashboard and CLI;
- **through Redis clients**, over the [Redis protocol](/resp/), so existing Redis libraries and applications connect unchanged;
- **over HTTP and gRPC** from any language, with the [HTTP API](/rest-api/) and [gRPC](/grpc/), and with the [official clients](/sdks/).

It stores strings, hashes, lists, sets, sorted sets, JSON documents, streams, geo sets and bitmaps, with TTLs, atomic batches, backups, health checks and metrics.

## What it is written in {#stack}

The engine of [SSDiskDB 1.0](/ssdiskdb-1-0/) is written in **Rust** on Google LevelDB. Its dashboard and command line are written in **Go**. On a four-core laptop it answers about [52,000 reads a second](/architecture/benchmarks/). 1.0 is a preview; the released version, 0.5, is written in TypeScript and runs on Node.js.

## Who should use it {#who}

- Node.js and TypeScript teams that need persistent key-value storage without operating a separate database.
- Services whose cache or data set is larger than the RAM they want to pay for, especially on VPS and small servers.
- Teams moving Redis workloads that use common data types and commands and want to keep their Redis client during the move.

## Why it exists {#why}

RAM is fast but expensive, and in most caches the majority of keys are rarely read. SSDiskDB keeps every key on SSD/NVMe, where capacity is cheap and data survives restarts, and spends RAM only on the keys that are actually hot.

## How it differs from Redis {#vs-redis}

Redis is an in-memory data store with optional persistence; SSDiskDB is disk-first with an optional in-memory cache. Redis offers replication, clustering, Lua and the full command set; SSDiskDB is single-node, implements a [subset of Redis commands](/resp/), and adds embedded use in Node.js, conditional atomic batches, verified encrypted backups and per-application namespaces. See [SSDiskDB vs Redis](/blog/ssdiskdb-vs-redis/).

## Install {#install}

```bash
npm install @manojgowdain/ssdiskdb@0.5          # 0.5: library and CLI
npx ssdiskdb start                         # server with dashboard on :8971, gRPC on :8972
```

To try 1.0, use its [Docker preview](/guides/install-1-0/).

## Official resources {#resources}

| Resource | Where |
| --- | --- |
| Documentation | <https://ssdiskdb.js.org> |
| Source code and issues | <https://github.com/manojgowdain/ssdiskdb> |
| npm package | [`@manojgowdain/ssdiskdb`](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) |
| JSR package | [`@manojgowdain/ssdiskdb`](https://jsr.io/@manojgowdain/ssdiskdb) |
| Licence | Apache-2.0 |
| Guide for AI coding agents | [/ai/](/ai/) |

## What it is not {#not}

It is a single-node database: no replication or clustering yet. It is not a drop-in replacement for every Redis application (check yours with `ssdiskdb migrate commands`), and not a SQL database (a small SQLite file holds only accounts and settings).

## Related documentation {#related}

- [Node.js native API](/sdks/nodejs/)
- [Redis compatibility](/resp/)
- [Limitations](/architecture/limitations/)
- [SSDiskDB Architecture](/architecture/)
