---
title: "How to Set TTL in SSDiskDB"
description: "Set a TTL in milliseconds, check remaining lifetime, update expiration, remove a TTL, and understand when SSDiskDB treats a key as expired."
keywords: ["how to set TTL in SSDiskDB","SSDiskDB key expiration","set expiration in SSDiskDB","Node.js database TTL","check remaining TTL in SSDiskDB","remove expiration with persist","update a key TTL in Node.js"]
slug: /guides/how-to-set-ttl-in-ssdiskdb/
sidebar_position: 2
---

Use the `ttl` option on `set` to create an expiring value. SSDiskDB measures durations in milliseconds and exposes helpers to inspect, update, and remove expiration.

## How it works {#how-it-works}

Set a finite TTL when writing the record. Later, `ttl(key)` returns remaining milliseconds, `expire(key, durationMs)` resets the duration, and `persist(key)` removes expiration. An expired value is treated as absent by reads.

## Example {#example}

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data" });
try {
  await db.set("session:abc", { userId: 42 }, { ttl: 60_000 });
  console.log(await db.ttl("session:abc"));
  await db.expire("session:abc", 120_000);
  await db.persist("settings:theme");
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

The duration is milliseconds, not seconds. `ttl` returns `-1` for an existing key without expiry and `-2` for missing or expired data. Background cleanup is bounded; do not treat TTL as a precise job scheduler.

## Frequently asked questions {#faq}

### How do I set a 5-minute TTL? {#faq-1}

Pass `ttl: 300_000` to `set`; TTL durations are in milliseconds.

### How do I remove a TTL? {#faq-2}

Call `persist(key)` to remove the expiration from a live String key.

## Related documentation {#related}

- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [Troubleshoot TTL Not Working in SSDiskDB](/troubleshooting/ttl-not-working/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [Caching with SSDiskDB](/use-cases/caching/)
