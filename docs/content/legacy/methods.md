---
title: "SSDiskDB 0.5 Methods: What Differs from the 1.0 Client"
description: "Which methods SSDiskDB 0.5 shares with the 1.0 client, and the ones only 0.5 has: transactions with multi, publish and subscribe, health, info and repair."
keywords: ["SSDiskDB 0.5 API", "SSDiskDB multi exec", "SSDiskDB pub/sub Node.js"]
slug: /legacy/methods/
sidebar_label: "Methods"
sidebar_position: 3
---

The data methods of 0.5 are the same as in 1.0, so use the [API reference](/api/) for them: strings, counters, keys, hashes, lists, sets, sorted sets, JSON, streams, places, bits, `atomic` and `cas`.

This page has the differences.

| | 0.5 | 1.0 client |
| --- | --- | --- |
| `queue`, `topic`, `lock` | no | yes |
| `rateLimit` | not in 0.5.0 | yes, with a 1.0 server |
| `multi`, `exec`, `watch` | when the folder is open in your program | no |
| `publish`, `subscribe` | when the folder is open in your program | [topics](/api/messaging/) |
| Health, repair and backup methods | when the folder is open in your program | the server's command line |

## Change several keys together {#atomic}

Use `atomic`: it makes all changes or none.

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("stock", 3);

const { ok } = await db.atomic({
  checks: [{ key: "stock", equals: 3 }],
  operations: [
    { type: "set", key: "stock", value: 2 },
    { type: "set", key: "order:1", value: "paid" },
  ],
});
console.log(ok, await db.get("stock"));
await db.close();
```

```text output
true 2
```

### multi and exec {#multi}

`multi` collects writes and `exec` runs them in order. They are **not** all-or-nothing: if the program stops in the middle, some writes are kept. Prefer `atomic`.

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.multi();
console.log(await db.set("a", 1));
await db.incr("a");
await db.exec();
console.log(await db.get("a"));
await db.close();
```

```text output
QUEUED
2
```

`discard` forgets the collected writes.

## Publish and subscribe {#pubsub}

Messages reach the subscribers in your program, and Redis clients connected to it. They are not stored.

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
const subscription = await db.subscribe("news", (message) => console.log("got", message));
await db.publish("news", "hello");
await subscription.unsubscribe();
await db.close();
```

```text output
got hello
```

`psubscribe("news.*", (channel, message) => …)` listens to every channel that matches.

## Look after the database {#maintenance}

| Method | What it does |
| --- | --- |
| `health()` | `ok`, `degraded` or `error`, with the reasons |
| `info()` | Disk use, speed and LevelDB details |
| `usage()` | What takes up space |
| `stats()` | Counts of reads, writes and cache hits since the start |
| `metricsText()` | The same for Prometheus |
| `checkIntegrity({ repair })` | Checks every record, and repairs the indexes if you ask |
| `compact()` | Gives unused disk space back |
| `setReadOnly(true)` | Refuses writes until you set it to `false` |
| `flush()` | **Deletes all data**, and keeps accounts and settings |

Backups have [their own page](/legacy/backup/).
