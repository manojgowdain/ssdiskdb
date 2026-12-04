---
title: "TTL and Key Expiration in SSDiskDB"
description: "Set time-to-live values, inspect remaining lifetime, update or remove expiration, and understand SSDiskDB's lazy reads and bounded cleanup worker."
keywords: ["SSDiskDB TTL","Node.js key expiration","LevelDB TTL","expire key in SSDiskDB","how SSDiskDB expires keys","check remaining TTL in Node.js"]
slug: /features/ttl-expiration/
sidebar_position: 4
---

SSDiskDB can expire a key of any type: `expire` on a hash or sorted set applies to every field or member. A single hash field or sorted-set member can also get its own TTL through the `ttl` option of `hset` and `zset`. TTL values are expressed in milliseconds; `ttl` reports remaining time with `-1` for no expiry and `-2` for a missing or expired record.

## How it works {#how-it-works}

A record stores its expiration metadata, and the database maintains an ordered TTL index for bounded background cleanup. Reads also check expiration, so an expired key is treated as absent even before a cleanup pass removes its physical record.

## Example {#example}

```js
await db.set("session:abc", { userId: 42 }, { ttl: 60_000 });
const remainingMs = await db.ttl("session:abc");
await db.expire("session:abc", 120_000); // reset to 2 minutes
await db.persist("permanent:key"); // remove expiration
```

## Limitations and trade-offs {#limitations}

TTL is not a scheduler for arbitrary jobs, and expiration timing is not a promise that a callback fires at the exact millisecond. Use explicit expiration options on writes where available; transport support varies. `expire` accepts a TTL duration in milliseconds.

## Frequently asked questions {#faq}

### What does `ttl()` return for a persistent key? {#faq-1}

`-1` means the key exists without an expiration; `-2` means absent or expired; otherwise the result is remaining milliseconds.

### Does an expired key always disappear at the exact deadline? {#faq-2}

It is treated as absent on reads at/after expiry and is physically removed by bounded cleanup; do not rely on exact-time background scheduling.

## Related documentation {#related}

- [How to Set TTL in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [Caching with SSDiskDB](/use-cases/caching/)
