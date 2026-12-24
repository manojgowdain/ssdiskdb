---
slug: ttl-key-expiration-nodejs
title: "TTL and Key Expiration in Node.js with SSDiskDB"
description: "Expire keys automatically in Node.js with SSDiskDB: TTLs in milliseconds, remaining time, extending or removing expiry, per-field TTLs and background cleanup."
keywords: ["TTL caching database", "database with expiration support", "Node.js key expiration", "expire keys Node.js", "TTL in milliseconds"]
tags: [tutorial, caching, nodejs]
authors: [ssdiskdb]
date: 2026-12-14
---

Caches, sessions, one-time codes and rate limits all need data that disappears on its own. SSDiskDB stores an expiry time with every record and removes expired data automatically, on every data type, and the expiry survives restarts because it lives on disk.

<!-- truncate -->

## The problem {#problem}

Deleting stale data yourself means timers that die with the process, cron jobs, and races between readers and the cleanup. Expiry belongs in the storage layer.

## How expiry works in SSDiskDB {#how}

- Each record carries its absolute expiry time (milliseconds since the epoch).
- Reads check it: an expired key is reported as missing immediately, even before cleanup.
- A single background worker walks an ordered expiry index and deletes expired records in small batches. There are no per-key timers.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("otp:ada", "481516", { ttl: 100 });  // 100 ms
await db.set("profile:ada", { plan: "pro" });     // no expiry
console.log(await db.ttl("profile:ada"));          // -1: never expires
console.log(await db.ttl("nobody"));               // -2: does not exist

await db.expire("profile:ada", 60_000);            // expire in a minute
console.log((await db.ttl("profile:ada")) > 59_000);
await db.persist("profile:ada");                    // remove the expiry again
console.log(await db.ttl("profile:ada"));

await new Promise((resolve) => setTimeout(resolve, 150));
console.log(await db.get("otp:ada"));               // expired
await db.close();
```

```text output
-1
-2
true
-1
undefined
```

TTLs are milliseconds: `{ ttl: 60_000 }` is one minute.

### Expiry on hashes and sorted sets

Hash fields and sorted-set members are separate records, so each can have its own TTL; `expire(name, ms)` sets it on all of them.

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.hset("session:9", "user", "ada");
await db.hset("session:9", "csrf", "x1y2", { ttl: 50 }); // this field only
await new Promise((resolve) => setTimeout(resolve, 100));
console.log(await db.hgetall("session:9"));
await db.close();
```

```text output
{ user: 'ada' }
```

## Use cases {#use-cases}

Cache entries, sessions, password-reset tokens, one-time codes, rate-limit windows, temporary locks.

## Advantages {#advantages}

Millisecond precision, expiry on every type, no timers in your code, and correct behaviour across restarts.

## Limitations and considerations {#limitations}

- A plain `set` without `ttl` clears an existing expiry (as in Redis); use `keepTtl: true` to keep it.
- Expired records occupy disk until the worker removes them (normally within a second or two).

## Performance considerations {#performance}

Cleanup runs in bounded batches (500 keys per tick by default, configurable with `ttl: { cleanupBatchSize, cleanupInterval }` when opening), so it never blocks the event loop for long.

## FAQ {#faq}

### Why is my TTL expiring too fast?

You probably passed seconds. SSDiskDB's Node.js API uses milliseconds. (Over the Redis protocol, `EXPIRE` takes seconds as in Redis.)

### Does `ttl()` return seconds or milliseconds?

Milliseconds, with `-1` for no expiry and `-2` for a missing key.

## Related {#related}

- [Persistent caching in Node.js](/blog/nodejs-persistent-caching/)
- [Build a session store](/blog/nodejs-session-store/)
- [Rate limiting](/blog/rate-limiting-nodejs/)
- [TTL documentation](/features/ttl-expiration/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
