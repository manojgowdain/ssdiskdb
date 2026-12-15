---
title: "Fix TTL Not Working or Expiring Too Fast"
description: "Why an SSDiskDB key does not expire, or expires too soon: seconds versus milliseconds, set clearing a TTL, keepTtl, per-field expiry and checking with pttl."
keywords: ["SSDiskDB TTL not working","debug key expiration","TTL milliseconds Node.js","check SSDiskDB ttl result","why did my SSDiskDB key not expire","debug ttl expiration in LevelDB"]
slug: /troubleshooting/ttl-not-working/
sidebar_position: 1
---

When a key seems not to expire, first check the duration unit and the actual `ttl()` return value. SSDiskDB TTL durations are milliseconds; a value intended as seconds can be much longer if passed without conversion.

## How it works {#how-it-works}

Confirm the same key and database path are used for write and read. Check `ttl(key)` while the record is live, verify the `ttl` option was passed to `set`, then inspect whether `-1` indicates a persistent key or `-2` indicates missing/expired data.

## Example {#example}

```js
await db.set("debug:session", "value", { ttl: 5_000 });
console.log(await db.ttl("debug:session")); // remaining milliseconds
await new Promise(resolve => setTimeout(resolve, 5_100));
console.log(await db.get("debug:session")); // undefined after expiry
```

## Limitations and trade-offs {#limitations}

Physical deletion may happen in a bounded cleanup pass, but reads treat the key as expired at its deadline. TTL is not a callback or job scheduler; if observed data persists, verify the database path and inspect recent set/expire calls.

## Frequently asked questions {#faq}

### Is TTL specified in seconds? {#faq-1}

No. SSDiskDB accepts TTL durations in milliseconds.

### Why does `ttl()` return `-1`? {#faq-2}

The key exists but has no expiration; use the TTL option on write or call `expire`.

## Related documentation {#related}

- [How to Set TTL in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/)
- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
