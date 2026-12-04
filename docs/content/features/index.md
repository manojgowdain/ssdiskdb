---
title: "SSDiskDB Features"
description: "Explore SSDiskDB's LevelDB storage, TTL, cache, data structures, transports, and management tools with verified examples and clear implementation limits."
keywords: ["SSDiskDB features","LevelDB database features","persistent Node.js key-value store","SSDiskDB TTL and cache","what features does SSDiskDB support","LevelDB-backed JavaScript database features"]
slug: /features/
---

SSDiskDB is an embedded JavaScript and TypeScript key-value database. This directory covers features verified in the repository, including persistent LevelDB records, TTL, a bounded in-process cache, collection APIs, and selected network transports.

## Browse features pages {#browse}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/): Learn how SSDiskDB stores records in LevelDB, owns a local database directory, encodes values, and handles indexes, TTL, persistence, and limits.
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/): Keep JavaScript key-value records on disk across orderly restarts with SSDiskDB and LevelDB; learn setup, lifecycle, durability scope, and limits.
- [SSDiskDB In-Memory Cache](/features/in-memory-cache/): Understand SSDiskDB's optional bounded process-local LRU cache, its invalidation and TTL behavior, configuration, and how it relates to LevelDB.
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/): Set time-to-live values, inspect remaining lifetime, update or remove expiration, and understand SSDiskDB's lazy reads and bounded cleanup worker.
- [Batch Operations in SSDiskDB](/features/batch-operations/): Group supported SSDiskDB set and delete operations into a LevelDB batch, reduce request overhead, and understand atomicity and transport limits.
- [String Key-Value API in SSDiskDB](/features/strings/): Store and retrieve JSON-compatible or binary values with SSDiskDB's String API, including updates, existence checks, TTL, scans, and batching.
- [Hashes in SSDiskDB](/features/hashes/): Use SSDiskDB hash methods to set, read, list, and delete named fields, with examples and details about HTTP, gRPC, storage, and limits.
- [Lists in SSDiskDB](/features/lists/): Use SSDiskDB list operations for local queue-like collections, including left and right pushes, pops, range reads, indexing, and important limits.
- [Sets in SSDiskDB](/features/sets/): Store unique serialized members with SSDiskDB Set methods, test membership, enumerate values, and understand collection and transport limitations.
- [Sorted Sets in SSDiskDB](/features/sorted-sets/): Use SSDiskDB sorted-set methods to associate members with numeric scores, inspect order and rank, and understand storage and transport constraints.
- [Bit Operations and Bitfields in SSDiskDB](/features/bit-operations/): Learn which bitmap and bitfield calls SSDiskDB implements, see Node.js examples, and review the differences from Redis bitfield semantics.
- [Geospatial Methods in SSDiskDB](/features/geospatial/): Store longitude and latitude members and calculate distances or radius matches with SSDiskDB's geospatial methods and documented limits.
- [JSON Documents in SSDiskDB](/features/json/): Store JSON-compatible documents and read or update simple paths with SSDiskDB's jsonset, jsonget, and jsondel methods, with examples.
- [Streams in SSDiskDB](/features/streams/): Append records and read ranges with SSDiskDB stream methods, with Node.js examples and clear limits around consumer groups and persistence costs.
- [Local Pub/Sub Messaging in SSDiskDB](/features/publish-subscribe/): Publish messages to local SSDiskDB subscribers with the in-process broker, learn the API lifecycle, and understand why it is not a message queue.

## How it works {#how-it-works}

A Node.js process owns a LevelDB directory. The client exposes promise-based methods for strings and several collection families; HTTP RPC and gRPC run the same operation catalog (transactions and Pub/Sub stay local), while the RESP adapter covers a command subset. Feature pages call out those differences rather than implying universal parity.

## Limitations and trade-offs {#limitations}

SSDiskDB is not a SQL database or a drop-in Redis replacement. Replication, clustering, sharding, backups, restore workflows, and a production message queue are not implemented. Some advanced structures are serialized whole values and can incur write amplification.

## Frequently asked questions {#faq}

### Which storage engine does SSDiskDB use? {#faq-1}

LevelDB is the persistent storage engine for data. A small SQLite file in the same folder holds accounts, allowed servers and dashboard sessions.

### Are all features available on every transport? {#faq-2}

Almost. HTTP RPC and gRPC run the whole operation catalog except transactions and Pub/Sub, which are local-only. RESP covers a subset of commands.

## Related documentation {#related}

- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [SSDiskDB Protocols](/protocols/)
- [SSDiskDB Architecture](/architecture/)
