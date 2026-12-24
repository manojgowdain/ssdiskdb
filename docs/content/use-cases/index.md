---
title: "SSDiskDB Use Cases: Caching, Storage, Redis"
description: "Where SSDiskDB fits: persistent caching for Node.js, durable key-value storage, low-memory servers, and moving Redis workloads with an existing Redis client."
keywords: ["SSDiskDB use cases","embedded database use cases","persistent Node.js cache","local key-value storage","when to use SSDiskDB","use LevelDB as embedded Node.js storage"]
slug: /use-cases/
---

SSDiskDB fits applications that want persistent key-value storage on SSD, shared by programs in any language or (in 0.5) inside one Node.js process, with optional TTL, and a small set of data structures or network adapters. The suitability depends on data size, write patterns, and operational requirements.

## Browse use cases pages {#browse}

- [Moving a Redis Workload to SSDiskDB](/use-cases/redis-alternative/): When a Redis workload fits SSDiskDB, how existing Redis clients connect to it, how to migrate data with TTLs, and why new code should use the native API.
- [Using SSDiskDB as a Persistent Cache Layer](/use-cases/caching/): Use SSDiskDB as a persistent cache in front of your primary database: cache-aside, TTLs, warm restarts, sizing the in-memory layer and invalidation patterns.

## How it works {#how-it-works}

A service opens one LevelDB directory and uses the local SDK. For controlled remote calls, the same owning process can expose selected authenticated transports. Use TTL for expiring application records and the bounded cache only when measured workloads benefit.

## Limitations and trade-offs {#limitations}

It is not a distributed cache, multi-node database, durable message queue or analytics engine: replication, clustering, sharding and high availability are not implemented. Redis applications can switch only when they use [supported commands](/resp/).

## Frequently asked questions {#faq}

### Is SSDiskDB a good fit for every Redis use case? {#faq-1}

No. It suits workloads that use the supported commands on one node; clustering, Lua, WATCH and distributed caching are not provided. `ssdiskdb migrate commands` checks your application.

### Can I use it as an embedded store in a Node.js app? {#faq-2}

With 0.5, yes: a local Node.js client owns a LevelDB directory. [1.0](/ssdiskdb-1-0/) always runs as a server.

## Related documentation {#related}

- [SSDiskDB as a Redis Alternative](/use-cases/redis-alternative/)
- [Caching with SSDiskDB](/use-cases/caching/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [SSDiskDB Node.js SDK](/sdks/nodejs/)
