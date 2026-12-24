---
title: "Open-Source, Disk-Based Redis Alternative"
description: "SSDiskDB is an open-source, disk-based Redis alternative: data on SSD, hot keys in RAM, and a Redis protocol port your Redis libraries connect to unchanged."
keywords: ["Redis alternative", "open-source Redis alternative", "Redis alternative for Node.js", "low-memory Redis alternative", "disk-based Redis alternative", "self-hosted Redis alternative"]
hide_table_of_contents: false
---

# A Persistent, Disk-Based Redis Alternative for Node.js

**SSDiskDB** is an open-source key-value database that keeps data on SSD or NVMe instead of RAM, caches only the hottest keys in memory, and speaks the Redis protocol (RESP2 and RESP3), so Redis applications connect with their existing Redis library and a new `redis://` address. It is Apache-2.0 licensed, self-hosted, and built for Node.js.

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

## What is SSDiskDB? {#what}

A disk-first key-value database built on [LevelDB](https://github.com/google/leveldb): **Persistent Storage. Intelligent Caching.** You can embed it in a Node.js process, run it as a server reached over gRPC or HTTP, or point a Redis library at its Redis port. It stores strings, hashes, lists, sets, sorted sets, streams, JSON documents, geospatial sets and bitmaps, all with millisecond TTLs.

## Why developers look for a Redis alternative {#why}

- **RAM cost.** Redis is an in-memory data store: the whole data set occupies memory. When most keys are rarely read, that memory is mostly paying for cold data.
- **Persistence.** Redis persists through RDB snapshots and AOF logs that you configure and operate. A disk-first store is durable by design.
- **Simplicity.** Many Node.js services only need a fast persistent store, not a separate server.
- **Licensing.** Redis changed its licence in 2024; some teams prefer Apache-2.0 or BSD components.

## How SSDiskDB works {#how}

```text
Application ──► SSDiskDB ──► in-memory cache (optional, LRU/LFU, sized by you)
                    └──────► LevelDB on SSD / NVMe (every key, durable, survives restarts)
```

Writes go to LevelDB's write-ahead log before they are acknowledged. Reads check the in-memory cache first and fall back to disk. Expired keys are removed by a background worker. Remote applications each get an API key and an isolated namespace.

## A basic example {#example}

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", { cache: { enabled: true, maxEntries: 10_000 } });
await db.set("user:1", "Manoj", { ttl: 60 * 60_000 }); // one hour
await db.zset("leaderboard", "manoj", 120);
console.log(await db.get("user:1"));                    // "Manoj"
console.log(await db.zrevrange("leaderboard", 0, 9));   // [ "manoj" ]
await db.close();
```

Or keep your Redis library. `ssdiskdb service install` opens a Redis port, and `ssdiskdb server add my-app` prints an API key to sign in with:

```js
import { createClient } from "redis";
const client = createClient({ url: "redis://my-app:<api-key>@localhost:6379" });
await client.connect();
await client.set("user:1", "Manoj");
```

## SSDiskDB vs Redis {#comparison}

| | Redis | SSDiskDB |
| --- | --- | --- |
| Where data lives | RAM | SSD/NVMe (LevelDB), hot keys optionally in RAM |
| Data larger than memory | Requires more RAM or eviction | Normal |
| Persistence | RDB / AOF, configured separately | Built in; `sync` mode fsyncs every write |
| Latency for cold keys | In-memory | Disk read (tens of microseconds on NVMe, embedded) |
| Deployment | Server | Embedded in Node.js, or server (Redis protocol, HTTP, gRPC) |
| Redis protocol | Full | RESP2 and RESP3, [170 commands](/resp/#commands); no Lua, consumer groups or cluster commands |
| Transactions | MULTI/EXEC, WATCH, Lua | MULTI/EXEC and WATCH over the Redis protocol, conditional atomic batches in the native API; no Lua |
| Replication and clustering | Yes | No (single node) |
| Backups | RDB files | Point-in-time, encrypted, verified backups |
| Licence | RSALv2 / SSPLv1 / AGPLv3 | Apache-2.0 |

We have not benchmarked SSDiskDB against Redis on equal hardware and do not claim it is faster. SSDiskDB's own measurements are on the [performance page](/performance/).

## Supported features {#features}

- [Strings](/features/strings/), [hashes](/features/hashes/), [lists](/features/lists/), [sets](/features/sets/), [sorted sets](/features/sorted-sets/), [streams](/features/streams/), [JSON](/features/json/), [geospatial](/features/geospatial/), [bitmaps](/features/bit-operations/)
- [TTL and expiration](/features/ttl-expiration/) on every type
- [In-memory cache](/features/in-memory-cache/): LRU or LFU, entry and byte limits
- [Atomic transactions](/features/transactions/) and compare-and-set
- [Backups and restore](/features/backup-restore/) with encryption
- [Redis compatibility](/resp/) and a [Redis migration tool](/guides/migrate-from-redis/)
- [Monitoring](/monitoring/) with Prometheus, [dashboard](/dashboard/), [CLI](/cli/)

## Open source and self-hosted {#open-source}

SSDiskDB is developed in the open on [GitHub](https://github.com/manojgowdain/ssdiskdb) under the Apache-2.0 licence and published to [npm](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) and [JSR](https://jsr.io/@manojgowdain/ssdiskdb). It runs wherever Node.js runs: a laptop, a VPS, Docker or Kubernetes. See [self-hosting](/blog/self-hosted-redis-alternative/).

## When Redis is the better choice {#when-not}

Choose Redis (or Valkey) if you need in-memory latency for every key, replication or clustering, Lua scripting (including libraries such as BullMQ that depend on it), streams with consumer groups, or Redis modules. SSDiskDB's [limitations](/architecture/limitations/) are documented.

## FAQ {#faq}

### Is SSDiskDB a drop-in Redis replacement? {#drop-in}

For applications that use its [supported commands](/resp/#commands), switching is a URL change: node-redis, ioredis and redis-py were tested unchanged. Check your application with `npx ssdiskdb migrate commands --source redis://localhost:6379`, and read the [differences from Redis](/resp/#differences).

### Does SSDiskDB use less memory than Redis? {#memory}

Its memory use is the Node.js process, LevelDB's block cache and the cache size you configure, independent of how much data is stored. Redis needs memory for the whole data set.

### Can I migrate my Redis data? {#migrate}

Yes: `npx ssdiskdb migrate redis --source redis://… --target …` copies strings, hashes, lists, sets and sorted sets with their TTLs and verifies the result.

### Is it production-ready? {#production}

It is a single-node database with durability options, backups, health checks and metrics. Read the [production checklist](/blog/ssdiskdb-production-configuration/) and [limitations](/architecture/limitations/) before deploying.

## Learn more {#learn-more}

- [Getting started](/blog/getting-started-with-ssdiskdb/) · [Installation guide](/guides/how-to-install-ssdiskdb/)
- [When to look for a Redis alternative](/blog/redis-alternative/) · [Redis alternatives in 2027](/blog/redis-alternative-2027/) · [SSDiskDB vs Redis](/blog/ssdiskdb-vs-redis/)
- [Documentation reference](/reference/) · [GitHub](https://github.com/manojgowdain/ssdiskdb)
