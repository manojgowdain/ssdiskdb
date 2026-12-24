---
slug: ssdiskdb-architecture-explained
title: "SSDiskDB Architecture Explained"
description: "Inside SSDiskDB: how records, TTLs and sorted-set indexes are laid out in LevelDB, how locks, batches and the cache stay consistent, and how transports work."
keywords: ["SSDiskDB architecture", "LevelDB key-value architecture", "how SSDiskDB stores data", "embedded database design Node.js", "LSM tree cache design"]
tags: [architecture]
authors: [ssdiskdb]
date: 2026-12-14
---

SSDiskDB is a small codebase on top of a well-understood engine. Knowing how it lays out data explains its performance and its limits, so this article walks from the storage engine up to the network.

<!-- truncate -->

## The layers {#layers}

```text
Native API · HTTP API · gRPC · HTTP RPC · Redis protocol · CLI control channel
        │  operation catalog (what exists, what writes, what needs confirmation)
DatabaseCore
  ├─ per-key locks, atomic batches
  ├─ in-memory cache (LRU/LFU)
  ├─ data types: strings, hashes, sorted sets (+ index), lists, sets, streams, JSON, geo
  ├─ TTL engine (ordered expiry index, background cleanup)
  └─ backups, metrics, health
LevelDB (data)            SQLite (accounts, API keys, sessions)
```

## LevelDB: the engine {#leveldb}

LevelDB is a log-structured merge tree. Writes go to a write-ahead log and an in-memory table; full tables are written to sorted files on disk and merged in the background. Keys are stored in sorted byte order, which SSDiskDB uses for prefix scans, expiry ordering and sorted-set ranges.

## Key layout {#layout}

| Data | Key | Notes |
| --- | --- | --- |
| String, list, set, JSON, stream, geo | `s:<key>`, `l:<key>`, … | one record per key |
| Hash field | `h:<name>:<field>` | one record per field |
| Sorted-set member | `z:<name>:<member>` | holds the score |
| Sorted-set index | `zs:<name>:<encoded score>:<member>` | score encoded so byte order = numeric order |
| Expiry index | `ttl/<19-digit ms>/<key>` | ordered by expiry time |

Every record is wrapped in a small envelope with an optional expiry timestamp. Because hashes and sorted sets use one record per field or member, updating one field never rewrites the whole collection. Names containing `:` are escaped, so `a:b` + field `c` and `a` + field `b:c` never collide.

## Consistency {#consistency}

- Every operation on a key holds that key's lock (in process).
- Multi-key writes (`atomic`, `mset`, `rename`, …) lock all keys in sorted order and commit one LevelDB batch, which is all-or-nothing even after a crash.
- Index rows (expiry, sorted-set score) are written in the same batch as the record they describe.
- The cache is invalidated inside the write's lock, so it never returns stale data.

## Expiry {#ttl}

Reads check the expiry stored with the record. A background worker walks the `ttl/` range up to "now" in batches of 500 and deletes expired records, together with their index rows.

## Transports {#transports}

All network interfaces call the same catalog operations. Remote callers are wrapped in a namespace (`client:<id>:`) derived from their API key; an operation without a namespace mapping is refused rather than allowed to reach the global keyspace. Maintenance operations (backups, read-only mode) are not reachable remotely at all.

## A look at the data {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.hset("user:1", "name", "Ada");
await db.zset("scores", "ada", 42, { ttl: 60_000 });
const report = await db.checkIntegrity();
console.log(report.ok, report.records, report.recordsByType);
await db.close();
```

```text output
true 2 { hash: 1, zset: 1 }
```

`checkIntegrity()` verifies that every record decodes and that the expiry and score indexes agree with the records.

## Limitations that follow from the design {#limitations}

- One process owns a LevelDB folder.
- Collections stored as one record (lists, sets, streams, JSON) are rewritten on change.
- Counting a sorted set walks its index.
- Single node; replication would need a change log, which is designed but not built.

## Related {#related}

- [Architecture documentation](/architecture/)
- [Storage, durability and integrity](/architecture/storage-durability/)
- [What is disk-based caching?](/blog/what-is-disk-based-caching/)
- [How SSDiskDB stores data](/questions/how-does-ssdiskdb-store-data/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [source on GitHub](https://github.com/manojgowdain/ssdiskdb).
