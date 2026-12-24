---
title: "SSDiskDB Architecture: LevelDB, Cache and APIs"
description: "How SSDiskDB is built: a Rust engine in 1.0 and Node.js in 0.5 on LevelDB, record layout, TTL and sorted-set indexes, the cache, and the gRPC, HTTP and Redis APIs."
keywords: ["SSDiskDB architecture","SSDiskDB Rust engine","LevelDB database architecture","SSDiskDB record encoding","how SSDiskDB is architected"]
slug: /architecture/
---

One process owns a LevelDB folder on your SSD and answers every request for it. The gRPC, HTTP and Redis protocol servers, the dashboard and the CLI all go through that process, so they see the same data.

That process is a **Rust program** in [SSDiskDB 1.0](/ssdiskdb-1-0/) (preview), and a **Node.js process** in 0.5 (released). Both use the same files on disk.

## How it works {#how-it-works}

```text
Request -> gRPC / HTTP / Redis protocol
        -> API key: which application, which namespace
        -> operation, with a lock on the keys it changes
        -> cache in RAM (optional)  -> LevelDB -> SSD / NVMe
                                       |-> expiry index and clean-up worker
                                       |-> sorted-set score index
```

- **LevelDB** keeps keys sorted, writes every change to a log first, and merges files in the background.
- **Records** carry their expiry time. Hashes and sorted sets use one record per field or member; lists, sets, streams and JSON documents use one record per key.
- **A small SQLite file** holds settings, allowed servers and API keys, apart from your data.
- **Locks** protect each key while an operation changes it. `atomic()` applies a whole batch or nothing.

## The programs of 1.0 {#programs}

| Program | Language | Port | Job |
| --- | --- | --- | --- |
| `ssdiskdb-server` | Rust | 8971 HTTP, 8972 gRPC, Redis protocol when turned on | Stores the data and answers applications |
| `ssdiskdb-dashboard` | Go and React | 8970 | The web interface, with its own accounts |
| `ssdiskdb` | Go | none | The command line, on the server or on your computer |

In 0.5 one Node.js process does all three jobs, and an application can also open the folder directly.

## Limitations and trade-offs {#limitations}

One process owns a folder at a time. There is no replication, clustering or distributed transaction. Redis persistence files cannot be opened. See [all limitations](/architecture/limitations/).

## Frequently asked questions {#faq}

### Is SSDiskDB a standalone database server? {#faq-1}

In 1.0, yes, always. In 0.5 it is a Node.js library that can also run as a server.

### Does an HTTP or gRPC server create a second storage engine? {#faq-2}

No. Every interface uses the same process and the same LevelDB folder.

### Which language is SSDiskDB written in? {#faq-3}

The 1.0 engine is written in Rust, its dashboard and CLI in Go, and the dashboard's interface in TypeScript with React. Version 0.5 is written in TypeScript.

## Related documentation {#related}

- [SSDiskDB 1.0](/ssdiskdb-1-0/)
- [Benchmarks](/architecture/benchmarks/)
- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [SSDiskDB Protocols](/protocols/)
- [SSDiskDB Performance](/performance/)
