---
slug: nodejs-persistent-caching
title: "Persistent Caching in Node.js with the Cache-Aside Pattern"
description: "Build a persistent cache in Node.js that survives restarts: cache-aside with TTLs, invalidation on writes, stampede protection and warm-up, using SSDiskDB."
keywords: ["Node.js caching database", "persistent storage for Node.js", "Node.js persistent cache", "cache-aside Node.js", "local persistent cache"]
tags: [caching, nodejs, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

An in-process `Map` is the simplest cache in Node.js, and it is empty after every deploy. A persistent cache keeps expensive results on disk across restarts, so a new process starts warm. This tutorial builds the cache-aside pattern with SSDiskDB, including expiry, invalidation and protection against stampedes.

<!-- truncate -->

## The problem {#problem}

Restarts are frequent: deploys, crashes, autoscaling. Each one empties an in-memory cache, and the first minutes afterwards send every request to the slow source (a database, an external API, a rendering step). That cold-start spike is often worse than the steady state the cache was meant to fix.

## How cache-aside works {#how}

1. Read the cache.
2. On a hit, return the cached value.
3. On a miss, load from the source, store the result with a TTL, and return it.
4. When the source changes, delete (or overwrite) the cached key.

With SSDiskDB the cache is LevelDB on local disk, with an optional in-memory layer for the hottest keys. The in-memory layer starts empty after a restart; the disk layer does not.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const cache = new SSDiskDB("./cache", { cache: { enabled: true, maxEntries: 5_000 } });
let sourceCalls = 0;

async function loadUserFromDatabase(id) {
  sourceCalls++;
  return { id, name: `user-${id}` }; // stands in for a slow query
}

async function getUser(id) {
  const key = `user:${id}`;
  const cached = await cache.get(key);
  if (cached !== undefined) return cached;
  const user = await loadUserFromDatabase(id);
  await cache.set(key, user, { ttl: 10 * 60_000 }); // keep for 10 minutes
  return user;
}

async function renameUser(id, name) {
  // ...update the database here, then invalidate:
  await cache.del(`user:${id}`);
}

console.log(await getUser(7));
console.log(await getUser(7));
await renameUser(7, "Ada");
await getUser(7);
console.log("source calls:", sourceCalls);
await cache.close();
```

```text output
{ id: 7, name: 'user-7' }
{ id: 7, name: 'user-7' }
source calls: 2
```

The second call is served from the cache; the rename invalidates the key, so the third call reloads it.

## Stampede protection {#stampede}

When many requests miss the same key at once, a naive cache sends them all to the source. In SSDiskDB, concurrent reads of the same key are serialized by a per-key lock, so the storage layer is read once. For the *source* call, coalesce misses in your code:

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const cache = new SSDiskDB("./cache");
const inflight = new Map();
let sourceCalls = 0;

async function cached(key, ttl, load) {
  const hit = await cache.get(key);
  if (hit !== undefined) return hit;
  if (!inflight.has(key)) {
    inflight.set(key, (async () => {
      try {
        const value = await load();
        await cache.set(key, value, { ttl });
        return value;
      } finally {
        inflight.delete(key);
      }
    })());
  }
  return inflight.get(key);
}

const results = await Promise.all(Array.from({ length: 20 }, () =>
  cached("report:today", 60_000, async () => { sourceCalls++; return { total: 42 }; })));
console.log(results.length, results[0], "source calls:", sourceCalls);
await cache.close();
```

```text output
20 { total: 42 } source calls: 1
```

## Warm-up after deploys {#warm-up}

With the in-memory layer enabled, `await cache.cacheWarm("user:")` preloads keys with a prefix from disk into RAM, so the first requests after a restart hit memory instead of disk.

## Use cases {#use-cases}

API responses, rendered fragments, results of expensive queries, third-party API calls with rate limits, computed recommendations.

## Advantages {#advantages}

No cold start after restarts, a cache far larger than RAM, TTLs stored on disk, and no extra server to run.

## Limitations and considerations {#limitations}

- One process owns a cache folder. Several Node.js processes should share one SSDiskDB server (gRPC) instead of opening the same folder.
- Values must be JSON-compatible or Buffers; convert `Date` and class instances yourself.

## Performance considerations {#performance}

Embedded reads take tens of microseconds from disk and a few microseconds from the in-memory layer. Measure with `stats().operations.get` ([monitoring](/monitoring/)).

## FAQ {#faq}

### Does the cache survive a crash?

Yes. Every write is in LevelDB's write-ahead log before `set` resolves. Use `storage: { durability: "sync" }` if it must also survive power loss.

### How do I share the cache between several Node.js processes?

Run `ssdiskdb start` and connect each process over gRPC. See [how to connect over gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/).

## Related {#related}

- [Reduce RAM costs with disk-based caching](/blog/reduce-ram-cost-with-disk-based-caching/)
- [TTL and key expiration](/blog/ttl-key-expiration-nodejs/)
- [Caching with Express.js](/blog/express-caching-middleware/)
- [Caching use case](/use-cases/caching/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [get started](/blog/getting-started-with-ssdiskdb/), [GitHub](https://github.com/manojgowdain/ssdiskdb).
