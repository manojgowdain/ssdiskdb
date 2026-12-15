---
title: "Sets in SSDiskDB: Unique Members per Key"
description: "Store unique members with SSDiskDB sets: sadd, srem, smembers, sismember and scard, how members are compared, and size guidance for set-based collections."
keywords: ["SSDiskDB sets","Node.js set data structure","persistent unique members","LevelDB set API","how to add values with sadd in SSDiskDB","check set membership in Node.js"]
slug: /features/sets/
sidebar_position: 9
---

SSDiskDB Set methods include `sadd`, `srem`, `smembers`, `sismember`, and `scard`. Members are serialized as a whole collection rather than stored as a Redis-compatible indexed set.

## How it works {#how-it-works}

Pass a collection name and an array of values to `sadd`; use `sismember` or `smembers` for reads. The implementation offers basic membership behavior, but it does not implement the broader set algebra command family.

## Example {#example}

```js
await db.sadd("roles", ["reader", "editor"]);
const isEditor = await db.sismember("roles", "editor");
const roles = await db.smembers("roles");
```

## Limitations and trade-offs {#limitations}

Updates rewrite the collection value, so very large sets may have write amplification. The API is available locally, over HTTP RPC and over gRPC (through the generic `Call` RPC). This is not a Redis-compatible Set engine.

## Frequently asked questions {#faq}

### Does SSDiskDB support set intersection and union? {#faq-1}

The current Set API provides basic add/remove/membership/cardinality methods, not the full Redis set-algebra command family.

### Are Set operations available through gRPC? {#faq-2}

No. Use the local API or supported HTTP RPC methods.

## Related documentation {#related}

- [Lists in SSDiskDB](/features/lists/)
- [Sorted Sets in SSDiskDB](/features/sorted-sets/)
- [SSDiskDB HTTP API](/rest-api/)
