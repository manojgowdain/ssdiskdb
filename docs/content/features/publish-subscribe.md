---
title: "In-Process Publish/Subscribe in SSDiskDB"
description: "SSDiskDB Pub/Sub: subscribe to channels and glob patterns and publish messages within one Node.js process, with delivery semantics and remote limitations."
keywords: ["SSDiskDB Pub/Sub","in-process Node.js publish subscribe","local event messaging","JavaScript Pub/Sub API","publish and subscribe to SSDiskDB messages","local Node.js Pub/Sub example"]
slug: /features/publish-subscribe/
sidebar_position: 15
---

SSDiskDB provides local `publish`, `subscribe`, and pattern-subscription methods backed by an in-process broker. It lets clients using the local process API deliver messages to current listeners.

## How it works {#how-it-works}

Subscribe with a callback before publishing. The returned subscription can be unsubscribed; the client also tracks subscriptions for its own unsubscribe and close lifecycle. Delivery occurs synchronously within the process broker.

## Example {#example}

```js
const sub = await db.subscribe("orders", message => {
  console.log("received:", message);
});
await db.publish("orders", "created");
sub.unsubscribe();
```

## Limitations and trade-offs {#limitations}

Messages are not persisted, replayed, or delivered across processes. Remote HTTP and gRPC clients reject Pub/Sub, and RESP accepts `PUBLISH` but answers an error to `SUBSCRIBE`. `unsubscribe(channel)` removes every listener the client added to the channel; a subscription handle removes only its own. Do not use it as a durable broker or job queue.

## Frequently asked questions {#faq}

### Does Pub/Sub work across Node.js processes? {#faq-1}

No. The broker and subscribers are held in memory in one process.

### Are messages stored for offline subscribers? {#faq-2}

No. Pub/Sub is live callback delivery, not a persistent event log.

## Related documentation {#related}

- [How to Publish and Subscribe Messages in SSDiskDB](/guides/how-to-use-pubsub/)
- [Streams in SSDiskDB](/features/streams/)
- [SSDiskDB Use Cases](/use-cases/)
