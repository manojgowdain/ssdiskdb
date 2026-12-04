---
title: "What Is SSDiskDB? A LevelDB Node.js Database"
description: "SSDiskDB is an embedded LevelDB-backed key-value database for Node.js with TTL and selected network adapters; learn what it is and is not."
keywords: ["what is SSDiskDB","SSDiskDB database","LevelDB database for Node.js","persistent JavaScript key-value store","is SSDiskDB a database server","what engine does SSDiskDB use"]
slug: /questions/what-is-ssdiskdb/
sidebar_position: 1
---

SSDiskDB is an embedded, LevelDB-backed key-value database library for Node.js. A local application opens a database directory and uses the JavaScript/TypeScript client; optional network interfaces can be started by the owning process.

## How it works {#how-it-works}

The client stores serialized records in LevelDB and provides String operations, selected collection APIs, TTL, batch and scan helpers, and optional cache. HTTP RPC and gRPC run the same operation catalog; the RESP adapter covers a command subset.

## Limitations and trade-offs {#limitations}

It is not a SQL database (a small SQLite file holds only accounts and settings), not a managed service, and not a full Redis-compatible server. Replication, clustering, sharding, and built-in backup/restore management are not available.

## Frequently asked questions {#faq}

### What engine does SSDiskDB use? {#faq-1}

LevelDB.

### Is SSDiskDB a Redis replacement? {#faq-2}

Not a drop-in replacement. It can be evaluated for selected embedded Node.js use cases, with major compatibility and operational differences.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [SSDiskDB Architecture](/architecture/)
- [SSDiskDB Use Cases](/use-cases/)
- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
