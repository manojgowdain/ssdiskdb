---
title: "SSDiskDB In-Memory Cache"
description: "Understand SSDiskDB's optional bounded process-local LRU cache, its invalidation and TTL behavior, configuration, and how it relates to LevelDB."
keywords: ["SSDiskDB in-memory cache","bounded LRU cache for LevelDB","Node.js database cache","persistent cache","enable SSDiskDB cache","cache LevelDB records in process memory"]
slug: /features/in-memory-cache/
sidebar_position: 3
---

SSDiskDB can keep a bounded LRU cache of decoded-record payloads in the current process. The cache is an optimization in front of LevelDB; it is not the source of truth and does not replace persistent storage.

## How it works {#how-it-works}

Cache capacity is configured when opening the local database. Hits refresh recency; writes, deletes, expiration changes, flushes, and namespace flushes invalidate affected entries. Expired records are not meant to be served as live values.

## Example {#example}

```js
const db = await connect({
  storagePath: "./data/app-db",
  cache: { enabled: true, maxEntries: 10_000 },
});
```

The cache is off unless `enabled` is `true`; `maxEntries` alone does not turn it on.

A server started with the CLI enables it with `--cache` (or the `SSDISKDB_CACHE_ENTRIES` environment variable, for Docker):

```bash
ssdiskdb start --path ./data --cache 10000
```

The dashboard's Overview shows the hit rate.

## Limitations and trade-offs {#limitations}

The cache is process-local and bounded by entry count, not a shared distributed cache. It does not expose a Redis protocol cache or guarantee lower latency for every workload. Measure hit rate and memory use with representative traffic before enabling it.

## Frequently asked questions {#faq}

### Is the cache required for correctness? {#faq-1}

No. SSDiskDB correctness does not depend on the optional cache.

### Is the cache shared between processes? {#faq-2}

No. Each process has its own in-memory cache, and the same LevelDB directory should not be opened by independent writers.

## Related documentation {#related}

- [Caching with SSDiskDB](/use-cases/caching/)
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [SSDiskDB Performance](/performance/)
- [SSDiskDB Architecture](/architecture/)
