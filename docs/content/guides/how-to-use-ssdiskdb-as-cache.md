---
title: "How to Cache API Responses with SSDiskDB"
description: "Use SSDiskDB as a persistent cache for API responses: the cache-aside pattern, cache keys, TTLs, invalidation on writes and enabling the in-memory hot layer."
keywords: ["cache API responses with SSDiskDB","Node.js persistent cache example","cache API responses with TTL","LevelDB cache","cache API response in SSDiskDB","implement a TTL cache in Node.js"]
slug: /guides/how-to-use-ssdiskdb-as-cache/
sidebar_position: 9
---

This guide shows an application-level cache-aside pattern. SSDiskDB persists cache entries to LevelDB and supports expiry; its optional in-memory LRU is a separate optimization.

## How it works {#how-it-works}

Read a stable cache key first. On a miss, fetch the source data, store the response with a TTL, and return it. Decide how to invalidate the entry when the underlying data changes.

## Example {#example}

```js
async function getFeaturedProducts(db) {
  const key = "api-cache:featured-products";
  const cached = await db.get(key);
  if (cached !== undefined) return cached;

  // fetchFeaturedProducts is your application's source request.
  const products = await fetchFeaturedProducts();
  await db.set(key, products, { ttl: 60_000 });
  return products;
}
```

## Limitations and trade-offs {#limitations}

This is not a built-in HTTP middleware. It does not prevent stampedes, coordinate invalidation between processes, implement HTTP cache-control, or provide a shared distributed cache. Avoid caching secrets or user-specific responses under shared keys.

## Frequently asked questions {#faq}

### How long is the example cache entry kept? {#faq-1}

The example sets a TTL of 60,000 milliseconds, or one minute.

### Does SSDiskDB provide rate limiting? {#faq-2}

No. The example caches data; it does not implement a request-rate limiter.

## Related documentation {#related}

- [Caching with SSDiskDB](/use-cases/caching/)
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [SSDiskDB In-Memory Cache](/features/in-memory-cache/)
- [SSDiskDB Performance](/performance/)
