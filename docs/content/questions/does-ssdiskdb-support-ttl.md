---
title: "Does SSDiskDB Support TTL Expiration?"
description: "Yes. SSDiskDB supports TTL in milliseconds, remaining-time checks, expiration updates, and persistence controls, with transport and cleanup caveats."
keywords: ["does SSDiskDB support TTL","SSDiskDB expiration support","Node.js key TTL","set key expiration","how to set key expiration in SSDiskDB","what does SSDiskDB ttl return"]
slug: /questions/does-ssdiskdb-support-ttl/
sidebar_position: 3
---

Yes. `set`, `hset` and `zset` accept a `ttl` option in milliseconds, and `ttl`, `expire` and `persist` work on a key of any type.

## How it works {#how-it-works}

Expiration metadata is recorded with the data and indexed for bounded cleanup. Reads treat a key whose deadline has passed as absent, even if a background pass has not yet removed the underlying storage record.

## Example {#example}

```js
await db.set("token:1", "secret", { ttl: 30_000 });
const msLeft = await db.ttl("token:1");
```

## Limitations and trade-offs {#limitations}

TTL is a duration in milliseconds, not a precise job scheduler. Check support on the selected transport; not all local methods exist remotely.

## Frequently asked questions {#faq}

### What is the TTL unit? {#faq-1}

Milliseconds.

### Can expiration be removed? {#faq-2}

Yes, call `persist(key)` on a live key of any type.

## Related documentation {#related}

- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [How to Set TTL in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/)
- [Troubleshoot TTL Not Working in SSDiskDB](/troubleshooting/ttl-not-working/)
