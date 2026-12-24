---
slug: intelligent-caching-lru-lfu
title: "Intelligent Caching: LRU, LFU and Admission"
description: "How SSDiskDB decides what stays in RAM: LRU and LFU eviction, byte limits, second-hit admission, negative caching and stampede protection, with tested code."
keywords: ["LRU vs LFU cache", "cache admission policy", "negative caching", "cache stampede protection Node.js", "memory-bounded cache JavaScript"]
tags: [caching, architecture]
authors: [ssdiskdb]
date: 2026-12-14
---

A cache in front of disk only helps if it holds the right keys. SSDiskDB's in-memory layer has a few policies that decide which keys earn a place in RAM and which stay on disk. This article explains each one with a measurable example.

<!-- truncate -->

## The problem {#problem}

A plain LRU cache can be flushed by a single scan: read 100,000 keys once and every hot key is gone. A cache that only bounds entries can also exceed its memory budget if values are large.

## The policies {#how}

| Option | Effect |
| --- | --- |
| `policy: "lru"` | Evict the least recently used entry. Good for recency-driven traffic. |
| `policy: "lfu"` | Evict the least frequently used entry (oldest first among equals). Keeps a stable popular set. |
| `maxEntries`, `maxBytes` | Bound the number of entries and their approximate memory. |
| `admission: "second-hit"` | Cache a key only on its second miss, so one-off reads never evict anything. |
| `negativeTtl` | Remember "this key does not exist" for a while, so repeated lookups of missing keys skip disk. |
| `ttl` | Cap how long an entry may stay cached, independent of the key's own TTL. |

LevelDB stays the source of truth: every write invalidates the cached copy under the key's lock.

## Implementation: LFU survives a scan {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

async function hotKeysCachedAfterScan(policy) {
  const db = new SSDiskDB(`./data-${policy}`, { cache: { enabled: true, maxEntries: 10, policy } });
  for (let i = 0; i < 100; i++) await db.set(`k${i}`, i);
  for (let round = 0; round < 5; round++) for (let i = 0; i < 5; i++) await db.get(`k${i}`); // hot keys
  for (let i = 10; i < 100; i++) await db.get(`k${i}`);                                     // a one-off scan
  const before = (await db.stats()).cacheHits;
  for (let i = 0; i < 5; i++) await db.get(`k${i}`);
  const hits = (await db.stats()).cacheHits - before;
  await db.close();
  return hits;
}
console.log("lru:", await hotKeysCachedAfterScan("lru"), "of 5");
console.log("lfu:", await hotKeysCachedAfterScan("lfu"), "of 5");
```

```text output
lru: 0 of 5
lfu: 5 of 5
```

After the scan, the LRU cache holds only scanned keys; the LFU cache kept the five hot ones.

## Negative caching and stampedes {#negative}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", { cache: { enabled: true, negativeTtl: 5_000 } });
for (let i = 0; i < 3; i++) await db.get("feature:does-not-exist");
let stats = await db.stats();
console.log("misses:", stats.cacheMisses, "hits:", stats.cacheHits);

await db.set("popular", "v");
const before = (await db.stats()).reads;
await Promise.all(Array.from({ length: 50 }, () => db.get("popular")));
console.log("storage reads for 50 concurrent gets:", (await db.stats()).reads - before);
await db.close();
```

```text output
misses: 1 hits: 2
storage reads for 50 concurrent gets: 1
```

Concurrent misses on one key are coalesced by the per-key lock: the first reads disk, the rest are answered from memory.

## Use cases {#use-cases}

Catalogs with a popular head and a long tail, APIs hammered for non-existent IDs, analytics jobs that scan while users read.

## Advantages {#advantages}

Predictable memory, resistance to scans, fewer disk reads for missing keys, and no stampedes on cold keys.

## Limitations and considerations {#limitations}

- The cache holds string values read with `get`; hashes and other collections read from LevelDB.
- Per process; per-namespace limits are not available yet.
- Byte sizes are estimates (value bytes plus a fixed overhead).

## Performance considerations {#performance}

A cache hit costs a few microseconds embedded. Watch `cacheStats()` evictions: steady evictions of hot keys mean the cache is too small.

## FAQ {#faq}

### Which policy should I start with?

LRU for session-like traffic; LFU when a stable set of popular keys competes with scans or bursts.

### Does negative caching hide new keys?

No. Writing a key invalidates its negative entry immediately.

## Related {#related}

- [Cache documentation](/features/in-memory-cache/)
- [Reduce RAM costs with disk-based caching](/blog/reduce-ram-cost-with-disk-based-caching/)
- [Persistent caching in Node.js](/blog/nodejs-persistent-caching/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
