---
slug: rate-limiting-nodejs
title: "Rate Limiting in Node.js with Persistent Counters"
description: "Fixed-window and sliding-window rate limits in Node.js with SSDiskDB counters, TTLs and sorted sets; the limits survive restarts and work across processes."
keywords: ["rate limiting Node.js", "API rate limiter JavaScript", "fixed window rate limit", "sliding window rate limit sorted set", "persistent rate limiter"]
tags: [tutorial, nodejs]
authors: [ssdiskdb]
date: 2026-12-14
---

Rate limits protect APIs from abuse and accidental floods. The counters behind them need three things: atomic increments, automatic expiry, and storage that survives a restart (otherwise every deploy resets everyone's limits). SSDiskDB provides all three.

<!-- truncate -->

## The problem {#problem}

An in-memory counter resets on restart and is not shared between processes. Without atomic increments, concurrent requests can both read "4", both write "5", and exceed the limit.

## How it works {#how}

- **Fixed window:** one counter per client per window (for example per minute) with a TTL equal to the window. `incr` is atomic and keeps the TTL.
- **Sliding window:** a sorted set of request timestamps per client; remove entries older than the window and count the rest.

## Implementation: fixed window {#fixed}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");

async function allow(clientId, limit, windowMs) {
  const key = `rate:${clientId}:${Math.floor(Date.now() / windowMs)}`;
  await db.set(key, 0, { nx: true, ttl: windowMs }); // create the window once
  return (await db.incr(key)) <= limit;
}

const results = [];
for (let i = 0; i < 5; i++) results.push(await allow("api-key-1", 3, 60_000));
console.log(results);
await db.close();
```

```text output
[ true, true, true, false, false ]
```

## Implementation: sliding window {#sliding}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
let sequence = 0;

async function allowSliding(clientId, limit, windowMs) {
  const key = `rate:sliding:${clientId}`;
  const now = Date.now();
  await db.zremrangebyscore(key, "-inf", now - windowMs); // forget old requests
  if ((await db.zcard(key)) >= limit) return false;
  await db.zset(key, `${now}-${sequence++}`, now, { ttl: windowMs });
  return true;
}

const results = [];
for (let i = 0; i < 4; i++) results.push(await allowSliding("user-7", 2, 1_000));
console.log(results);
await db.close();
```

```text output
[ true, true, false, false ]
```

## Use cases {#use-cases}

Per-API-key limits, login attempt throttling, per-IP abuse protection, outgoing API call budgets.

## Advantages {#advantages}

Limits survive restarts, counters expire on their own, and through an SSDiskDB server all application instances share the same limits.

## Limitations and considerations {#limitations}

- Fixed windows allow bursts at the boundary (up to twice the limit across two adjacent windows).
- The sliding-window version does three calls that are not one atomic step, so heavy concurrency for the same client can slightly exceed the limit. Serialize per client, or accept the approximation.
- Over a network transport each check is one or more round trips; for very high request rates, keep a short-lived local counter in front.

## Performance considerations {#performance}

The fixed window costs two small writes per request. The sliding window's `zcard` counts the client's entries, so keep windows small.

## FAQ {#faq}

### Why `set` with `nx` before `incr`?

It creates the window with its TTL exactly once. `incr` keeps an existing TTL, so the counter disappears when the window ends.

### Can I return "retry after" headers?

`await db.pttl(key)` gives the milliseconds left in the current window.

## Related {#related}

- [TTL and key expiration](/blog/ttl-key-expiration-nodejs/)
- [Sorted sets and leaderboards](/blog/leaderboard-with-sorted-sets/)
- [Express.js caching middleware](/blog/express-caching-middleware/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
