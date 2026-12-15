---
title: "How to Publish and Subscribe in SSDiskDB"
description: "Publish and subscribe to messages with SSDiskDB in Node.js: channels, glob patterns, unsubscribing, the dashboard Pub/Sub page and in-process delivery limits."
keywords: ["how to use Pub/Sub in SSDiskDB","publish message with Node.js","subscribe to SSDiskDB messages","local JavaScript messaging","how to publish a message in SSDiskDB","how to subscribe to a Node.js channel"]
slug: /guides/how-to-use-pubsub/
sidebar_position: 3
---

SSDiskDB's Pub/Sub API is a local in-process callback broker. It is useful for simple notifications between components that share one Node.js process, not for durable messaging between services.

## How it works {#how-it-works}

Register the callback with `subscribe` before calling `publish`. The subscription returns an object with `unsubscribe`; clean up subscriptions during component or client shutdown. Pattern subscriptions are also available locally.

## Example {#example}

```js
const subscription = await db.subscribe("orders", message => {
  console.log("order event:", message);
});

const receiverCount = await db.publish("orders", "created");
console.log("listeners reached:", receiverCount);
subscription.unsubscribe();
```

## Limitations and trade-offs {#limitations}

A message is not persisted, retried, replayed, or delivered across processes. Remote HTTP and gRPC clients reject Pub/Sub, and RESP answers an error to `SUBSCRIBE`. Use a dedicated broker when delivery guarantees are required.

## Frequently asked questions {#faq}

### How do I receive a published message? {#faq-1}

Register a callback with `await db.subscribe(channel, callback)` before publishing.

### Can I use Pub/Sub for background jobs? {#faq-2}

No. It has no durable queue, acknowledgment, retry, or multi-worker coordination.

## Related documentation {#related}

- [Local Pub/Sub Messaging in SSDiskDB](/features/publish-subscribe/)
- [Streams in SSDiskDB](/features/streams/)
- [SSDiskDB Protocols](/protocols/)
