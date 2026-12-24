---
title: "SSDiskDB Limitations and Design Trade-offs"
description: "What SSDiskDB does not do yet: single-node only, a subset of Redis commands, full backups only, transaction scope, collection sizes and disk-first latency."
keywords: ["SSDiskDB limitations","disk-first database trade-offs","SSDiskDB Redis differences","single node key-value store","LevelDB limitations"]
slug: /architecture/limitations/
sidebar_position: 9
---

## Deployment {#deployment}

- **Single node.** No replication, failover or sharding yet. One process owns a database folder (LevelDB lock); other processes reach it through the server's transports or the CLI control channel. A [design for replication](https://github.com/manojgowdain/ssdiskdb/blob/main/docs/DISTRIBUTED_ARCHITECTURE.md) exists but is not implemented.
- **Availability** is that of one machine and its disk. Schedule backups.

- **1.0 is always a server.** Opening a folder inside a Node.js process works in 0.5 only.

## Data model {#data-model}

- Lists, sets, streams, geo sets, exact-count sets and JSON documents are stored as **one record per key** and rewritten on every change: keep them to thousands of items, not millions. Hashes and sorted sets store one record per field/member and scale much further.
- Sorted-set scores must be finite numbers. `zcard` and rank queries count index rows, so they are O(n) in the set size (range queries are not).
- Keys, hash fields and sorted-set members are UTF-8 strings; values can be any JSON value or binary data.

## Transactions {#transactions}

`atomic()` covers string keys and hash fields only; `MULTI`/`EXEC` is not atomic. See [transactions](/features/transactions/).

## Redis compatibility {#redis}

No Lua scripts or functions, no stream consumer groups, no cluster or replication, database 0 only. Most other Redis commands work, with the differences listed on [Redis compatibility](/resp/).

## Backups {#backups}

Full backups only; incremental backups need a change feed the LevelDB binding does not expose.

## Performance {#performance}

- An uncached read is a LevelDB read (tens of microseconds embedded); a network transport adds its round trip. The in-memory cache brings repeated reads to a few microseconds.
- Operation metrics add about 0.5 µs per call.
- `durability: "sync"` costs an fsync per write.

## Not planned in this roadmap {#not-planned}

Official clients beyond [Node.js, Python, Go, Rust and Java](/sdks/), an MCP server and ORM integrations are not planned. Other languages can use the [HTTP API](/rest-api/), [gRPC](/grpc/) or their Redis library.
