---
title: "TTL and Automatic Key Expiration in SSDiskDB"
description: "How SSDiskDB expires keys: millisecond TTLs stored on disk, lazy expiry on read, a background cleanup, per-field TTLs, and expiry in the dashboard and the CLI."
keywords: ["SSDiskDB TTL","Node.js key expiration","LevelDB TTL","expire key in SSDiskDB","how SSDiskDB expires keys","check remaining TTL in Node.js","set expiry in the SSDiskDB dashboard","ssdiskdb expire command"]
slug: /features/ttl-expiration/
sidebar_position: 4
---

SSDiskDB can expire a key of any type: `expire` on a hash or sorted set applies to every field or member. A single hash field or sorted-set member can also get its own TTL through the `ttl` option of `hset` and `zset`. TTL values are expressed in milliseconds; `ttl` reports remaining time with `-1` for no expiry and `-2` for a missing or expired record.

## How it works {#how-it-works}

A record stores its expiration metadata, and the database maintains an ordered TTL index for bounded background cleanup. Reads also check expiration, so an expired key is treated as absent even before a cleanup pass removes its physical record. Expiry times are stored on disk, so they survive a restart; keys that expired while the server was stopped are absent as soon as it starts again.

## Example {#example}

```js
await db.set("session:abc", { userId: 42 }, { ttl: 60_000 });
const remainingMs = await db.ttl("session:abc");
await db.expire("session:abc", 120_000); // reset to 2 minutes
await db.persist("permanent:key"); // remove expiration
```

Every expiry operation, with its arguments and return values, is listed in the [API reference for keys](/api/keys/).

## In the dashboard {#dashboard}

The [dashboard's Keys page](/dashboard/#expiry) has an **Expires** column that counts down the time left ("in 4 min") or says "never". Hover over it to see the exact date and time.

To change it, click the value in the Expires column (or **Change expiry** when viewing a key), then pick:

- **Never expire**,
- **5 minutes**, **1 hour**, **1 day**, **7 days** or **30 days** from now,
- **Custom length**, a number of seconds, minutes, hours or days,
- **Exact date and time**, in your own time zone,

and choose **Save expiry**. To change many keys at once, tick them and choose **Set expiry**.

For a hash or sorted set, the Keys page shows one row per field or member, but the expiry dialog sets the expiry of the **whole** hash or sorted set: every field gets the same expiry. To give one field or member its own expiry, use **Add key** (type "hash field" or "sorted-set member") or edit the field, and choose the expiry there.

The Overview's **Expiring soon** widget and the Storage page's **Time to expiry** panel show how many records expire within an hour, a day, a week, later or never.

Junior (read-only) accounts can see expiry times but not change them.

## With the CLI {#cli}

```bash
ssdiskdb ttl session:abc --path ./data             # remaining milliseconds
ssdiskdb expire session:abc 3600000 --path ./data  # expire in one hour
ssdiskdb persist session:abc --path ./data         # never expire
```

What the commands print:

| Command | Output |
| --- | --- |
| `ttl <key>` | Remaining milliseconds, such as `597871`; `-1` when the key has no expiry; `-2` when it does not exist |
| `expire <key> <ms>` | `true`, or `false` when the key does not exist |
| `persist <key>` | `true` when an expiry was removed, `false` when there was none |

The duration is always in milliseconds. When `ssdiskdb start` or the background service runs on the folder, the commands are carried out by that server. They also work against a remote server with `--remote http://host:8971` or `--grpc host:8972`, plus `--apiKey` and `--serverId`.

`ssdiskdb usage` ends with the same "Records by time left" summary as the dashboard (see [How much space is used](/monitoring/#space)).

## Limitations and trade-offs {#limitations}

TTL is not a scheduler for arbitrary jobs, and expiration timing is not a promise that a callback fires at the exact millisecond. Use explicit expiration options on writes where available; transport support varies. `expire` accepts a TTL duration in milliseconds.

When a key expires it is deleted for good. To keep a copy, take a [backup](/features/backup-restore/) first.

## Frequently asked questions {#faq}

### What does `ttl()` return for a persistent key? {#faq-1}

`-1` means the key exists without an expiration; `-2` means absent or expired; otherwise the result is remaining milliseconds.

### Does an expired key always disappear at the exact deadline? {#faq-2}

It is treated as absent on reads at/after expiry and is physically removed by bounded cleanup; do not rely on exact-time background scheduling.

### Why did changing one hash field's expiry change the others? {#faq-3}

`expire` (and the dashboard's expiry dialog) works on the whole hash. Give a single field its own expiry with the `ttl` option of `hset`, or with **Add key** in the dashboard.

## Related documentation {#related}

- [How to Set TTL in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/)
- [Dashboard: expiry](/dashboard/#expiry)
- [CLI reference](/cli/#data)
- [API reference: keys](/api/keys/)
- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [Caching with SSDiskDB](/use-cases/caching/)
