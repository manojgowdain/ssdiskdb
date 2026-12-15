---
title: "Lists in SSDiskDB: Push, Pop and Ranges"
description: "Use SSDiskDB lists for small queues and ordered collections: lpush, rpush, lpop, rpop, lrange, llen and lindex, and why lists should stay small in size."
keywords: ["SSDiskDB lists","Node.js list data structure","persistent list storage","LevelDB list operations","use lpush and rpush with SSDiskDB","read list values with lrange"]
slug: /features/lists/
sidebar_position: 8
---

The local SSDiskDB client provides list methods including `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, and `lindex`. Lists preserve order and can be useful for modest application collections.

## How it works {#how-it-works}

List methods read the current serialized array, modify it, then write the updated value. This provides a simple API, but the operation cost grows with the collection because the list is stored as a whole value.

## Example {#example}

```js
await db.rpush("recent-events", ["created", "validated"]);
const events = await db.lrange("recent-events", 0, -1);
console.log(events);
```

## Limitations and trade-offs {#limitations}

This is not a durable distributed job queue. There are no blocking pops, consumer groups, visibility timeouts, or multi-worker coordination. Large lists can incur write amplification, because each change rewrites the whole list.

## Frequently asked questions {#faq}

### Can lists be used as background job queues? {#faq-1}

Only for simple local experiments; SSDiskDB does not implement queue guarantees, blocking consumers, acknowledgements, or distributed workers.

### Are list methods available over gRPC? {#faq-2}

Yes, through the generic `Call` RPC.

## Related documentation {#related}

- [Sets in SSDiskDB](/features/sets/)
- [Streams in SSDiskDB](/features/streams/)
- [SSDiskDB Protocols](/protocols/)
