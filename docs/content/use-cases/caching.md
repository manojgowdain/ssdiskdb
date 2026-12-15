---
title: "Using SSDiskDB as a Persistent Cache Layer"
description: "Use SSDiskDB as a persistent cache in front of your primary database: cache-aside, TTLs, warm restarts, sizing the in-memory layer and invalidation patterns."
keywords: ["SSDiskDB caching","persistent Node.js cache","LevelDB API response cache","cache values with TTL","cache API responses with SSDiskDB","use LevelDB as a Node.js cache"]
slug: /use-cases/caching/
sidebar_position: 2
---

SSDiskDB can store application cache entries persistently and expire them with TTL. Its optional in-memory cache (LRU or LFU) is a separate process-local optimization in front of LevelDB; neither feature provides distributed cache coordination.

## Why cache on the SSD {#why}

The usual cache lives in RAM (`Application → Redis / RAM → Database`). RAM is very fast, but it gets expensive as the cached data grows. SSDiskDB stores cache entries on the server's SSD or NVMe instead, so the cache can be larger than memory and is still there after a restart:

```text
Application → SSDiskDB → optional cache (RAM) → LevelDB → SSD / NVMe
```

Use RAM, through the optional in-memory cache, for the hottest keys. Use the SSD for the larger body of reusable data. Your primary database stays the source of truth. A request then flows like this:

```text
API request → SSDiskDB: cache hit? → yes → return the data
                                   → no  → query the primary database
                                           → store the result in SSDiskDB with a TTL
                                           → return the data
```

## How it works {#how-it-works}

Use a stable namespaced key, serialize the response value through `set`, and provide a TTL in milliseconds. Use application logic for cache invalidation when source data changes. Avoid caching sensitive responses without an explicit data-protection policy.

## Example {#example}

```js
async function cacheAside(db, key, loadFromSource) {
  const cached = await db.get(key);
  if (cached !== undefined) return cached;

  const value = await loadFromSource();
  await db.set(key, value, { ttl: 60_000 });
  return value;
}
```

## Limitations and trade-offs {#limitations}

This example is application-level caching, not middleware or an HTTP response-cache product. There is no cross-process invalidation, stampede prevention, per-key locking contract for application logic, or cache-control policy integration.

## Frequently asked questions {#faq}

### Can SSDiskDB cache API responses? {#faq-1}

Yes, an application can store response values under keys and set TTL; the project does not ship a dedicated HTTP caching middleware.

### Is the in-memory cache a shared cache? {#faq-2}

No. It is bounded and local to the process.

## Related documentation {#related}

- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [SSDiskDB In-Memory Cache](/features/in-memory-cache/)
- [How to Cache API Responses with SSDiskDB](/guides/how-to-use-ssdiskdb-as-cache/)
- [SSDiskDB Performance](/performance/)
