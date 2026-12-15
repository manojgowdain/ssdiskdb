---
title: "How to Use Hashes in SSDiskDB (Examples)"
description: "Step-by-step SSDiskDB hash examples: create a hash, read and update fields, count and increment, give fields their own TTL and delete a whole hash safely."
keywords: ["how to use hashes in SSDiskDB","SSDiskDB hset hget example","Node.js hash field API","persistent hash records","store fields with hset in SSDiskDB","read hash values with hgetall"]
slug: /guides/how-to-use-hashes/
sidebar_position: 10
---

Hash methods are useful when an application wants to address fields under a shared collection name. SSDiskDB stores these fields in its Hash family and exposes a promise-based API.

## How it works {#how-it-works}

Use `hset(name, field, value)` for an individual field, `hget` to read it, and `hgetall` when the whole field map is needed. Use `hmset` to write a record of field/value pairs.

## Example {#example}

```js
await db.hmset("profile:42", {
  displayName: "Mina",
  role: "editor",
});
const role = await db.hget("profile:42", "role");
const profile = await db.hgetall("profile:42");
```

## Counters, per-field TTL and deleting a hash {#more}

```js
await db.hincrby("profile:42", "logins", 1);                 // atomic field counter
await db.hset("profile:42", "otp", "123456", { ttl: 60_000 }); // only this field expires
await db.hlen("profile:42");                                  // number of live fields
await db.del("profile:42", { type: "hash" });                  // delete every field
```

## Limitations and trade-offs {#limitations}

Hash support is not full Redis parity. Methods are available locally, over HTTP RPC and over gRPC. Confirm result and TTL semantics in the API reference.

## Frequently asked questions {#faq}

### Can I store an object with `hset`? {#faq-1}

Each call stores one field value; use `hmset` for multiple fields or the String `set` API for a whole object.

### Does gRPC support `hgetall`? {#faq-2}

Yes, through the generic `Call` RPC.

## Related documentation {#related}

- [Hashes in SSDiskDB](/features/hashes/)
- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB API Reference](/api/)
