---
title: "How to Set a TTL on Keys in SSDiskDB"
description: "Set, read, extend and remove key expiration in SSDiskDB from code, the dashboard or the CLI with the ttl option, expire, persist and pttl, all in milliseconds."
keywords: ["how to set TTL in SSDiskDB","SSDiskDB key expiration","set expiration in SSDiskDB","Node.js database TTL","check remaining TTL in SSDiskDB","remove expiration with persist","update a key TTL in Node.js","set expiry in the dashboard"]
slug: /guides/how-to-set-ttl-in-ssdiskdb/
sidebar_position: 2
---

Use the `ttl` option on `set` to create an expiring value. SSDiskDB measures durations in milliseconds and exposes helpers to inspect, update, and remove expiration. You can do the same in the dashboard and with the `ssdiskdb` command.

## How it works {#how-it-works}

Set a finite TTL when writing the record. Later, `ttl(key)` returns remaining milliseconds, `expire(key, durationMs)` resets the duration, and `persist(key)` removes expiration. An expired value is treated as absent by reads.

## In code {#example}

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

To give one hash field its own expiry, pass `ttl` to `hset`: `await db.hset("profile:1", "otp", "123456", { ttl: 300_000 })`. `expire` on the hash name applies to every field. The [API reference](/api/keys/) lists every expiry operation.

## In the dashboard {#dashboard}

1. Open the dashboard and go to **Keys**. Search for the key if needed.
2. In the **Expires** column, click the time left (or "never").
3. Choose **Never expire**, a preset (**5 minutes**, **1 hour**, **1 day**, **7 days**, **30 days**), **Custom length** (a number and seconds, minutes, hours or days), or **Exact date and time**.
4. Choose **Save expiry**. The column starts counting down.

To set the same expiry on several keys, tick them and choose **Set expiry**. New keys get their expiry in the **Add key** form. For a hash field row, the expiry dialog applies to the whole hash; the **Add key** form gives just that field its own expiry. More in the [dashboard guide](/dashboard/#expiry).

## With the CLI {#cli}

```bash
ssdiskdb expire session:abc 300000 --path ./data   # 5 minutes from now; prints true
ssdiskdb ttl session:abc --path ./data             # prints the milliseconds left
ssdiskdb persist session:abc --path ./data         # never expire; prints true
```

`ttl` prints `-1` for a key without expiry and `-2` for a key that does not exist; `expire` prints `false` when the key does not exist. These commands are passed to the running server when there is one, and also work on a remote server with `--remote` or `--grpc` plus `--apiKey` and `--serverId`. See the [CLI reference](/cli/#data).

## Limitations and trade-offs {#limitations}

The duration is milliseconds, not seconds. `ttl` returns `-1` for an existing key without expiry and `-2` for missing or expired data. Background cleanup is bounded; do not treat TTL as a precise job scheduler.

## Frequently asked questions {#faq}

### How do I set a 5-minute TTL? {#faq-1}

Pass `ttl: 300_000` to `set`; TTL durations are in milliseconds. In the dashboard, pick **5 minutes**; in a terminal, `ssdiskdb expire <key> 300000`.

### How do I remove a TTL? {#faq-2}

Call `persist(key)`, run `ssdiskdb persist <key>`, or choose **Never expire** in the dashboard. It works for any type of key.

### How do I see which keys expire soon? {#faq-3}

The dashboard's Keys page shows the time left for every key, and the Storage page and `ssdiskdb usage` group records by time left.

## Related documentation {#related}

- [TTL and Key Expiration in SSDiskDB](/features/ttl-expiration/)
- [Dashboard guide](/dashboard/#expiry)
- [Troubleshoot TTL Not Working in SSDiskDB](/troubleshooting/ttl-not-working/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [Caching with SSDiskDB](/use-cases/caching/)
