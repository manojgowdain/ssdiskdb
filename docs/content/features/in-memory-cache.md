---
title: "In-Memory Cache: LRU, LFU and Byte Limits"
description: "Configure SSDiskDB's in-memory cache: LRU or LFU eviction, entry and byte limits, negative caching, second-hit admission, warm-up and stampede protection."
keywords: ["SSDiskDB in-memory cache","LFU LRU cache LevelDB","Node.js database cache","cache stampede protection","enable SSDiskDB cache","cache hit ratio"]
slug: /features/in-memory-cache/
sidebar_position: 3
---

SSDiskDB can keep the hottest string values in process memory. LevelDB stays the source of truth: every write invalidates the key it touched while it holds the key's lock, and correctness never depends on the cache.

## Configure {#configure}

```js
const db = await connect({
  storagePath: "./data/app-db",
  cache: {
    enabled: true,
    maxEntries: 100_000,        // entry bound (default 10 000)
    maxBytes: 256 * 1024 ** 2,  // optional byte bound (approximate)
    policy: "lfu",              // "lru" (default) or "lfu"
    negativeTtl: 5_000,         // remember misses for 5 s (default off)
    admission: "second-hit",    // cache a key on its second miss (default "always")
    ttl: 60_000                 // optional cap on how long an entry stays cached
  }
});
```

```bash
ssdiskdb start --cache 100000 --cache-policy lfu --cache-max-bytes 268435456
```

The cache is off unless `enabled` is `true`.

| Option | Effect |
| --- | --- |
| `policy: "lru"` | Evicts the least recently used entry. |
| `policy: "lfu"` | Evicts the least frequently used entry (oldest first among equals): good when a stable hot set must survive scans. |
| `maxBytes` | Evicts until the estimated size (payload + key + overhead) fits. |
| `negativeTtl` | Answers repeated lookups of missing keys from memory. Writes invalidate the negative entry at once. |
| `admission: "second-hit"` | One-off reads do not evict hot entries. |

## Stampede protection {#stampede}

Concurrent reads of the same missing key are serialized by the key lock: the first reads LevelDB and fills the cache, the others are answered from it. 100 concurrent `get`s of a cold key cause one storage read.

## Warm-up, invalidation and statistics {#control}

```js
await db.cacheWarm("product:");          // preload string keys with this prefix
await db.cacheInvalidate("product:");    // drop them (no argument: everything)
await db.cacheStats();                   // { entries, bytes, evictions, policy, … }
(await db.stats()).cacheHits;            // hit/miss counters
```

`ssdiskdb info` and `/metrics` include hit ratio, entries, bytes and evictions.

## Limitations {#limitations}

The cache holds string values read with `get`; collections are read from LevelDB. It is per process, not shared. Per-namespace limits are not available yet.

## Related documentation {#related}

- [Caching with SSDiskDB](/use-cases/caching/)
- [Monitoring](/monitoring/)
- [Performance](/performance/)
