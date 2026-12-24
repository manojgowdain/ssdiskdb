---
slug: pubsub-nodejs
title: "Publish/Subscribe Messaging in JavaScript with SSDiskDB"
description: "In-process publish/subscribe in Node.js with SSDiskDB: channels, pattern subscriptions, unsubscribing, and when to use streams because messages are not stored."
keywords: ["Pub Sub messaging for JavaScript", "publish subscribe database", "Node.js pub sub", "pattern subscribe JavaScript", "in-process message bus Node.js"]
tags: [tutorial, nodejs]
authors: [ssdiskdb]
date: 2026-12-14
---

Publish/subscribe decouples the code that announces an event from the code that reacts to it. SSDiskDB includes a Pub/Sub broker with channels and glob patterns. It is deliberately simple: in-process, synchronous and not persisted. This article shows how to use it and when to reach for streams instead.

<!-- truncate -->

## The problem {#problem}

When one write should trigger several reactions (invalidate a cache, notify a dashboard, log an audit line), calling each reaction directly couples the modules together. A message bus lets publishers stay unaware of subscribers.

## How SSDiskDB Pub/Sub works {#how}

- `subscribe(channel, listener)` registers a listener and returns a handle with `unsubscribe()`.
- `psubscribe(pattern, listener)` matches channels with `*` and `?`.
- `publish(channel, message)` calls every matching listener **synchronously** and returns how many received it.
- Messages are strings; serialize objects with `JSON.stringify`.
- Delivery is within the process that owns the database. Nothing is stored: a message with no subscriber is gone.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");

const orders = await db.subscribe("orders:created", (message) => {
  const order = JSON.parse(message);
  console.log("email:", order.id);
});
const audit = await db.psubscribe("orders:*", (channel, message) => {
  console.log("audit:", channel, message);
});

const receivers = await db.publish("orders:created", JSON.stringify({ id: 17 }));
console.log("receivers:", receivers);

orders.unsubscribe();
console.log("after unsubscribe:", await db.publish("orders:created", "{}"));
audit.unsubscribe();
await db.close();
```

```text output
email: 17
audit: orders:created {"id":17}
receivers: 2
audit: orders:created {}
after unsubscribe: 1
```

## Pub/Sub or streams? {#streams}

If a consumer may be offline, or messages must not be lost, append them to a stream instead (`xadd`) and read them later (`xread`); streams are stored on disk. See [event logs with streams](/blog/event-log-with-streams/).

## Use cases {#use-cases}

Cache invalidation inside one service, live dashboard updates (the SSDiskDB dashboard has a Pub/Sub page), decoupling modules in a monolith.

## Advantages {#advantages}

Zero setup, pattern subscriptions, and no extra broker.

## Limitations and considerations {#limitations}

- In-process only: subscribers in other processes or remote clients do not receive messages. Over the Redis protocol, `PUBLISH` works but `SUBSCRIBE` does not.
- Synchronous delivery: a slow listener delays the publisher. Do heavy work asynchronously (`queueMicrotask` or a job queue).
- No persistence or delivery guarantees.

## Performance considerations {#performance}

Publishing is a function call per listener; it does not touch disk.

## FAQ {#faq}

### Can a remote client subscribe?

No. Remote HTTP and gRPC clients reject subscriptions. Use a stream and poll with `xread`.

### Is Pub/Sub compatible with Redis Pub/Sub?

The API is similar, but delivery is in-process. Redis clients can `PUBLISH` to SSDiskDB; they cannot `SUBSCRIBE`.

## Related {#related}

- [Event logs with streams](/blog/event-log-with-streams/)
- [Publish/subscribe documentation](/features/publish-subscribe/)
- [How to use Pub/Sub](/guides/how-to-use-pubsub/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
