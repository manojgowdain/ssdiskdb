---
slug: reduce-ram-cost-with-disk-based-caching
title: "Reduce RAM Costs with Disk-Based Caching in Node.js"
description: "Cut cache memory and server costs by keeping cold data on SSD and only the hot set in RAM: size an SSDiskDB cache, measure hit ratio, keep latency predictable."
keywords: ["reduce Redis infrastructure costs", "Redis alternative to reduce RAM usage", "low RAM caching database", "memory-efficient caching database", "reduce server memory consumption"]
tags: [caching, nodejs, operations]
authors: [ssdiskdb]
date: 2026-12-14
---

Caches tend to grow until they are the largest memory consumer on the server. Most of what they hold is rarely read. Disk-based caching keeps everything on SSD and only the frequently read keys in RAM, so memory follows the size of the hot set instead of the size of the data.

<!-- truncate -->

## The problem: paying RAM prices for cold data {#problem}

Access patterns are usually skewed: a small share of keys gets most of the reads. An in-memory cache must still hold every key it keeps, hot or cold, so memory grows with the data set. You pay for that memory on every server, all the time.

## How disk-based caching works {#how}

SSDiskDB stores every value in LevelDB on SSD or NVMe. In front of it sits a bounded in-memory cache. A read checks the cache first; on a miss it reads LevelDB (tens of microseconds embedded) and may admit the value to the cache. Writes always go to LevelDB first and invalidate the cached copy, so the cache never serves stale data.

## Implementation: a cache with a memory budget {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", {
  cache: {
    enabled: true,
    maxEntries: 50_000,
    maxBytes: 64 * 1024 * 1024, // never use more than ~64 MiB of RAM for cached values
    policy: "lfu",              // keep the frequently used keys
    admission: "second-hit"     // one-off reads do not push hot keys out
  }
});

for (let i = 0; i < 1000; i++) await db.set(`product:${i}`, { id: i, price: i * 3 });
for (let round = 0; round < 3; round++) {
  for (let i = 0; i < 50; i++) await db.get(`product:${i}`); // the hot set
}
const stats = await db.stats();
const cache = await db.cacheStats();
console.log(cache.policy, cache.entries);
console.log(stats.cacheHits, stats.cacheMisses);
await db.close();
```

```text output
lfu 50
50 100
```

The first two passes miss (second-hit admission caches a key on its second miss); the third pass is served from memory. Only the 50 hot keys occupy RAM; the other 950 live on disk.

## Sizing the cache {#sizing}

1. Start with the cache off and watch `stats().operations.get.p99Ms`.
2. Enable a cache sized for your expected hot set (`maxEntries`, and `maxBytes` as a hard memory cap).
3. Watch the hit ratio (`ssdiskdb_cache_hit_ratio` in `/metrics`) and p99 latency; grow the cache only while both improve.

## Advantages {#advantages}

- Memory use is a setting, not a consequence of data growth.
- Everything survives restarts; the cache refills from disk.
- Smaller servers or VPS plans become viable.

## Limitations and considerations {#limitations}

- Cold reads cost disk latency. If your access pattern is uniform (every key equally likely), a cache helps little.
- The SSDiskDB cache holds string values read with `get`; collections are read from LevelDB.
- The cache is per process.

## Performance considerations {#performance}

On an NVMe laptop, an embedded uncached `get` has a median around 25 µs and a cache hit a few µs ([performance](/performance/)). Over a network transport the round trip dominates both.

## FAQ {#faq}

### How much RAM does SSDiskDB need?

The Node.js process, LevelDB's own block cache (8 MiB by default, configurable with `storage.cacheSize`), and whatever you allow the record cache to use.

### LRU or LFU?

LRU suits recency-driven workloads (recent items are hot). LFU keeps a stable popular set even when scans or bursts touch many keys once. See the [cache documentation](/features/in-memory-cache/).

## Related {#related}

- [What is disk-based caching?](/blog/what-is-disk-based-caching/)
- [Intelligent caching: LRU, LFU and admission](/blog/intelligent-caching-lru-lfu/)
- [Persistent caching in Node.js](/blog/nodejs-persistent-caching/)
- [Redis alternative](/redis-alternative/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [get started](/blog/getting-started-with-ssdiskdb/).
