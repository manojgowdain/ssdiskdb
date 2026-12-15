---
title: "SSDiskDB Architecture: LevelDB, Cache and APIs"
description: "How SSDiskDB is built: LevelDB storage, record layout, sorted-set and TTL indexes, per-key locks, the in-memory cache and the gRPC, HTTP and Redis protocol transports."
keywords: ["SSDiskDB architecture","LevelDB embedded database architecture","Node.js storage engine design","SSDiskDB record encoding","how SSDiskDB is architected","single-process LevelDB ownership in Node.js"]
slug: /architecture/
---

SSDiskDB embeds LevelDB inside a Node.js process. A local client performs reads and writes against that store; dashboard, HTTP RPC, gRPC, and RESP act as adapters rather than independent databases.

## How it works {#how-it-works}

Core modules provide storage-key encodings, record serialization, a SQLite configuration store for accounts and allowed servers, per-key in-process locks, TTL index cleanup, an optional in-memory cache, latency metrics, backups and integrity checks. The Pub/Sub broker is also process-local. Transport implementations expose separate API subsets.

## Example {#example}

```text
Application -> SSDiskDB client -> DatabaseCore -> LevelDB
                         |-> TTL index and cleanup worker
                         |-> optional in-memory cache (LRU or LFU)
                         |-> HTTP RPC / gRPC / RESP adapters
```

## Limitations and trade-offs {#limitations}

Locks do not coordinate multiple processes. Some collection families rewrite whole serialized values, and the adapters do not introduce replication or distributed transactions. Redis replication, cluster, Sentinel, and persistence-file compatibility are not implied.

## Frequently asked questions {#faq}

### Is SSDiskDB a standalone database server? {#faq-1}

It is an embedded library by default; the application can start optional network listeners.

### Does an HTTP or gRPC server create a second storage engine? {#faq-2}

No. Those interfaces operate through the same database-owning process and LevelDB core.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [SSDiskDB Protocols](/protocols/)
- [SSDiskDB Performance](/performance/)
