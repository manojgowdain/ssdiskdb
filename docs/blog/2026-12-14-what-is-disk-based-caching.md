---
slug: what-is-disk-based-caching
title: "What Is Disk-Based Caching? SSD Caches Explained"
description: "Disk-based caching explained: how an SSD-backed cache with an in-memory hot layer works, its latency and durability trade-offs, and when it beats a RAM cache."
keywords: ["disk-based cache", "persistent disk cache", "what is disk-based caching", "SSD cache database", "disk-based caching database"]
tags: [caching, architecture]
authors: [ssdiskdb]
date: 2026-12-14
---

A disk-based cache stores cached data on SSD or NVMe instead of only in RAM. It is still a cache, sitting in front of a slower source of truth, but its capacity is set by disk space and its contents survive restarts. Modern NVMe drives read small records in tens of microseconds, which is far faster than the database queries or API calls being cached.

<!-- truncate -->

## The problem it solves {#problem}

RAM caches are fast and small. When the useful cache is larger than the RAM you want to pay for, you either evict data you would have reused, or you buy more memory. A disk-based cache lets the cache be as large as the working set while memory holds only the hottest part.

## How it works {#how}

```text
read  → in-memory layer (hit? return) → disk store (hit? return, maybe promote) → source of truth
write → disk store (durable) → invalidate in-memory copy
```

In SSDiskDB the disk store is LevelDB, a log-structured merge tree: writes are appended to a log and sorted into immutable table files in the background, which suits SSDs well. Each record carries its expiry time, and a background worker deletes expired records using an ordered expiry index.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", { cache: { enabled: true, maxEntries: 1000 } });
await db.set("weather:berlin", { tempC: 4 }, { ttl: 30 * 60_000 });
await db.get("weather:berlin"); // first read: from disk, then cached in RAM
await db.get("weather:berlin"); // second read: from RAM
const { cacheHits, cacheMisses } = await db.stats();
console.log({ cacheHits, cacheMisses });
await db.close();
```

```text output
{ cacheHits: 1, cacheMisses: 1 }
```

## Why developers use it {#why}

- **Capacity:** the cache can hold far more than RAM.
- **Warm restarts:** cached data is still there after a deploy.
- **Cost:** SSD capacity is much cheaper than RAM capacity.

## Advantages and trade-offs {#trade-offs}

| | RAM cache | Disk-based cache |
| --- | --- | --- |
| Hit latency | Nanoseconds to microseconds | Microseconds (RAM layer) to tens of microseconds (disk) |
| Capacity | RAM | Disk |
| After restart | Empty | Full |
| Write cost | Memory write | Log append (fsync optional) |

## Limitations and considerations {#limitations}

- Disk reads are slower than RAM reads; workloads where every request needs the lowest possible latency for any key belong in RAM.
- SSD write endurance matters for extremely write-heavy caches; LSM trees like LevelDB write sequentially, which helps.
- Disk space must be monitored: `ssdiskdb health` reports free space against a threshold.

## Performance considerations {#performance}

See the [performance page](/performance/) for measured SSDiskDB latencies and how to benchmark your own workload.

## FAQ {#faq}

### Is a disk-based cache the same as a database?

It can be both. SSDiskDB is a database that is often used as a cache: data is durable, and TTLs make it behave like a cache.

### Does it work on HDDs?

It works, but random reads on spinning disks are milliseconds, not microseconds. SSD or NVMe is recommended.

## Related {#related}

- [Reduce RAM costs with disk-based caching](/blog/reduce-ram-cost-with-disk-based-caching/)
- [SSDiskDB architecture explained](/blog/ssdiskdb-architecture-explained/)
- [LevelDB storage](/features/leveldb-storage/)
- [Redis alternative](/redis-alternative/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [get started](/blog/getting-started-with-ssdiskdb/).
