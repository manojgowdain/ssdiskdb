---
slug: express-caching-middleware
title: "Persistent Response Caching for Express.js with SSDiskDB"
description: "Add persistent response caching to an Express.js API with SSDiskDB: cache-aside middleware with TTLs, cache keys, invalidation on writes and clean shutdown."
keywords: ["Express.js caching", "Express cache middleware", "Node.js API response cache", "persistent cache Express", "SSDiskDB Express"]
tags: [nodejs, caching, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

Express APIs often recompute the same responses: product listings, search results, reports. A response cache answers repeated requests from storage. With SSDiskDB the cache is persistent, so it survives deploys, and it can be much larger than the process's memory.

<!-- truncate -->

## The problem {#problem}

Per-process memory caches are emptied on every deploy and duplicated in every worker. A shared Redis adds a server to operate.

## How it works {#how}

A middleware builds a cache key from the request (method and URL), returns the cached JSON if present, and otherwise wraps `res.json` to store the response with a TTL. Write routes delete the affected keys.

## Implementation {#implementation}

The caching logic, runnable on its own:

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const cache = new SSDiskDB("./http-cache", { cache: { enabled: true, maxEntries: 20_000 } });

function cacheResponses({ ttl }) {
  return async (req, res, next) => {
    if (req.method !== "GET") return next();
    const key = `http:${req.originalUrl}`;
    const hit = await cache.get(key);
    if (hit !== undefined) {
      res.set("X-Cache", "HIT");
      return res.json(hit);
    }
    res.set("X-Cache", "MISS");
    const json = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode === 200) cache.set(key, body, { ttl }).catch(() => {});
      return json(body);
    };
    next();
  };
}

// A tiny stand-in for Express's req/res to show the flow:
async function simulate(url) {
  const headers = {};
  let sent;
  const res = { statusCode: 200, set: (k, v) => { headers[k] = v; }, json: (body) => { sent = body; } };
  await cacheResponses({ ttl: 60_000 })({ method: "GET", originalUrl: url }, res, () => res.json({ items: [1, 2, 3] }));
  await new Promise((resolve) => setTimeout(resolve, 20)); // let the cache write finish
  return `${headers["X-Cache"]} ${JSON.stringify(sent)}`;
}
console.log(await simulate("/api/products?page=1"));
console.log(await simulate("/api/products?page=1"));
await cache.close();
```

```text output
MISS {"items":[1,2,3]}
HIT {"items":[1,2,3]}
```

In an Express app:

```js
import express from "express";

const app = express();
app.get("/api/products", cacheResponses({ ttl: 5 * 60_000 }), async (req, res) => {
  res.json(await loadProducts(req.query));
});

app.post("/api/products", express.json(), async (req, res) => {
  await saveProduct(req.body);
  const stale = await cache.scanKeys({ match: "http:/api/products*", count: 1000 }); // first page shown; loop over cursor for more
  await Promise.all(stale.keys.map((key) => cache.del(key)));
  res.status(201).end();
});

const server = app.listen(3000);
process.on("SIGTERM", () => server.close(() => cache.close()));
```

## Use cases {#use-cases}

Public catalog endpoints, expensive reports, aggregated dashboards, responses from slow upstream APIs.

## Advantages {#advantages}

Warm cache after deploys, cache size limited by disk rather than RAM, and simple invalidation by key pattern.

## Limitations and considerations {#limitations}

- Don't cache per-user responses under a shared key; include the user or skip caching for authenticated routes.
- Several Express processes should share one SSDiskDB server (gRPC) instead of opening the folder each.

## Performance considerations {#performance}

Embedded cache hits from the in-memory layer take microseconds; disk hits tens of microseconds, typically far below the cost of the work being cached.

## FAQ {#faq}

### Does this work with Express 5?

Yes; the middleware uses only `req.method`, `req.originalUrl`, `res.set`, `res.json` and `res.statusCode`.

### How do I clear the whole cache?

`await cache.flush()` or delete keys by prefix with `scanKeys` as above.

## Related {#related}

- [Fastify integration](/blog/fastify-caching-plugin/)
- [Persistent caching in Node.js](/blog/nodejs-persistent-caching/)
- [Session store](/blog/nodejs-session-store/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
