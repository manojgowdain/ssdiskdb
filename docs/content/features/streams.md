---
title: "Streams in SSDiskDB: Append-Only Event Logs"
description: "Append events to SSDiskDB streams with xadd, read ID ranges with xrange and resume after a position with xread, with ID rules and size limits explained."
keywords: ["SSDiskDB streams","Node.js append-only event records","xadd xrange xread","persistent stream API","append an event with xadd in SSDiskDB","read stream entries with xrange"]
slug: /features/streams/
sidebar_position: 14
---

SSDiskDB includes `xadd`, `xrange`, and `xread` methods for stream-like records. Entries carry an ID and a fields object and are stored as a serialized collection.

## How it works {#how-it-works}

Append fields with `xadd`; the API generates a `<ms>-<seq>` ID if `*` (or nothing) is passed, and generated IDs never go backwards. An explicit ID must be greater than the stream's last ID. `xrange` returns entries between two IDs, inclusive, and optionally limits the count. `xread` returns the entries after the given ID of each stream.

## Example {#example}

```js
const id = await db.xadd("audit", { action: "login", userId: 42 });
const events = await db.xrange("audit", "-", "+", 100);
```

## Limitations and trade-offs {#limitations}

Consumer groups, ACK, blocking reads and trimming are absent. Whole-value serialization makes large streams expensive to update. The API is available locally, over HTTP RPC and over gRPC, but not over RESP.

## Frequently asked questions {#faq}

### Are stream consumer groups supported? {#faq-1}

No. Consumer groups and acknowledgment workflows are not implemented.

### Is SSDiskDB Streams a Redis Streams replacement? {#faq-2}

No. This is a limited stream-like API with different storage and command semantics.

## Related documentation {#related}

- [Local Pub/Sub Messaging in SSDiskDB](/features/publish-subscribe/)
- [Lists in SSDiskDB](/features/lists/)
- [SSDiskDB Architecture](/architecture/)
