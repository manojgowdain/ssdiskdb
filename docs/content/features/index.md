---
title: "SSDiskDB Features: Data Types, TTL, Caching"
description: "Every SSDiskDB feature in one place: data structures, TTL, the in-memory cache, transactions, backups, persistence, Pub/Sub and Redis-compatible access."
keywords: ["SSDiskDB features","LevelDB database features","persistent Node.js key-value store","SSDiskDB TTL and cache","what features does SSDiskDB support","LevelDB-backed JavaScript database features"]
slug: /features/
---

SSDiskDB is a disk-first key-value database on LevelDB. Its [1.0 engine](/ssdiskdb-1-0/) (preview) is written in Rust and runs as a server; version 0.5 (released) runs in Node.js, as a server or inside your application. This directory covers the features of both, including persistent records, TTL, an in-memory cache with LRU or LFU eviction, transactions, backups, collection APIs, and network transports.

## Browse features pages {#browse}

- [How SSDiskDB Uses LevelDB for Storage](/features/leveldb-storage/): Why SSDiskDB is built on LevelDB: sorted keys, write-ahead log, LSM-tree compaction on SSD, the key layout it uses and what the folder lock means for you.
- [Persistent Key-Value Storage for Node.js](/features/persistent-storage/): SSDiskDB keeps every key on disk so data survives restarts and crashes: what persistence means, durability options, and how it differs from an in-memory store.
- [Backup and Restore for SSDiskDB Databases](/features/backup-restore/): Consistent point-in-time SSDiskDB backups while serving traffic, with gzip and AES-256-GCM, verified restore, scheduled retention and JSON Lines export.
- [In-Memory Cache: LRU, LFU and Byte Limits](/features/in-memory-cache/): Configure SSDiskDB's in-memory cache: LRU or LFU eviction, entry and byte limits, negative caching, second-hit admission, warm-up and stampede protection.
- [Atomic Batches and Compare-and-Set in SSDiskDB](/features/transactions/): SSDiskDB transactions: all-or-nothing atomic() batches with conditions, compare-and-set, atomic counters and MULTI/EXEC, with exact guarantees and limits.
- [Built-in Rate Limiting (Token Bucket) in SSDiskDB](/features/rate-limiting/): SSDiskDB's rateLimit counts requests per user, IP or API key with a GCRA token bucket: one atomic call over HTTP, gRPC, the CLI and every SDK, shared by all your servers.
- [TTL and Automatic Key Expiration in SSDiskDB](/features/ttl-expiration/): How SSDiskDB expires keys: millisecond TTLs stored on disk, lazy expiry on read, a bounded background cleanup worker, per-field TTLs and behaviour on restart.
- [Batch Writes, mget and mset in SSDiskDB](/features/batch-operations/): Read and write many keys at once in SSDiskDB with mget, mset, msetnx, mdelete and batch: one LevelDB batch per call, all or nothing, fewer round trips.
- [Strings and Keys in SSDiskDB: Set, Get, Incr](/features/strings/): The SSDiskDB string API: set with NX, XX and TTL options, get, append, counters, renames, key types and expiry commands that work across every data type.
- [Hashes in SSDiskDB: Fields, Counters, TTLs](/features/hashes/): SSDiskDB hashes store one record per field: set and read fields, atomic hmset, single-read hmget, field counters with hincrby, and a separate TTL per field.
- [Lists in SSDiskDB: Push, Pop and Ranges](/features/lists/): Use SSDiskDB lists for small queues and ordered collections: lpush, rpush, lpop, rpop, lrange, llen and lindex, and why lists should stay small in size.
- [Sets in SSDiskDB: Unique Members per Key](/features/sets/): Store unique members with SSDiskDB sets: sadd, srem, smembers, sismember and scard, how members are compared, and size guidance for set-based collections.
- [Sorted Sets and Score Ranges in SSDiskDB](/features/sorted-sets/): SSDiskDB sorted sets keep members ordered by a LevelDB score index: top-N, rank and score-range queries, reverse ranges, increments and range removal.
- [Bitmaps and Bit Operations in SSDiskDB](/features/bit-operations/): Use SSDiskDB bitmaps with setbit, getbit, bitcount, bitop and bitfield for flags and daily-active-user tracking, with offset limits and Redis differences.
- [Geospatial Distance and Radius Search](/features/geospatial/): Store longitude and latitude in SSDiskDB geo sets, compute haversine distances in meters, kilometers or miles, and find members within a radius in Node.js.
- [JSON Documents and Path Updates in SSDiskDB](/features/json/): Store JSON documents in SSDiskDB and read, update or delete nested values with dotted paths such as $.customer.name, with notes on supported path syntax.
- [Streams in SSDiskDB: Append-Only Event Logs](/features/streams/): Append events to SSDiskDB streams with xadd, read ID ranges with xrange and resume after a position with xread, with ID rules and size limits explained.
- [In-Process Publish/Subscribe in SSDiskDB](/features/publish-subscribe/): SSDiskDB Pub/Sub: subscribe to channels and glob patterns and publish messages within one Node.js process, with delivery semantics and remote limitations.

## How it works {#how-it-works}

One process owns a LevelDB directory. The client exposes promise-based methods for strings and several collection families; HTTP RPC and gRPC run the same operation catalog (transactions and Pub/Sub stay local), while the RESP adapter covers a command subset. Feature pages call out those differences rather than implying universal parity.

## Limitations and trade-offs {#limitations}

SSDiskDB is not a SQL database, and its Redis compatibility covers a subset of commands. Replication, clustering, sharding and a production message queue are not implemented. Some advanced structures are serialized whole values and can incur write amplification.

## Frequently asked questions {#faq}

### Which storage engine does SSDiskDB use? {#faq-1}

LevelDB is the persistent storage engine for data. A small SQLite file in the same folder holds accounts, allowed servers and dashboard sessions.

### Are all features available on every transport? {#faq-2}

Almost. HTTP RPC and gRPC run the whole data catalog, including `atomic()` and `cas()`; MULTI/EXEC and Pub/Sub subscriptions are local-only. RESP covers a subset of commands.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [SSDiskDB Protocols](/protocols/)
- [SSDiskDB Architecture](/architecture/)
