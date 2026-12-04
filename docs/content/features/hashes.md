---
title: "Hashes in SSDiskDB"
description: "Use SSDiskDB hash methods to set, read, list, and delete named fields, with examples and details about HTTP, gRPC, storage, and limits."
keywords: ["SSDiskDB hashes","Node.js hash field storage","persistent JavaScript object fields","LevelDB hash API","how to use hset and hget in SSDiskDB","store hash fields in LevelDB"]
slug: /features/hashes/
sidebar_position: 7
---

SSDiskDB exposes field-oriented Hash methods such as `hset`, `hget`, `hgetall`, `hmget`, and `hdel`. The storage model records fields individually under a hash name.

## How it works {#how-it-works}

Pass a collection name, field, and value to `hset`; read a field with `hget` or fetch the available field map with `hgetall`. Hash methods are available locally, through HTTP RPC and over gRPC. Hash names may contain `:`; `hset("a:b", "c", 1)` and `hset("a", "b:c", 1)` are different records.

## Example {#example}

```js
await db.hset("profile:42", "role", "editor");
const role = await db.hget("profile:42", "role");
const fields = await db.hgetall("profile:42");
```

## Limitations and trade-offs {#limitations}

This is not a complete Redis Hash implementation. Cross-family type metadata and Redis command parity are absent. Review the API reference for method coverage by transport before designing a remote application.

## Frequently asked questions {#faq}

### Can I use Hash methods over gRPC? {#faq-1}

Yes. `hget`, `hset` and `hdel` have typed RPCs, and the other Hash methods run through the generic `Call` RPC.

### Are Hash fields one serialized object? {#faq-2}

The current storage model is field-oriented rather than a single whole-object value.

## Related documentation {#related}

- [How to Use Hashes in SSDiskDB](/guides/how-to-use-hashes/)
- [String Key-Value API in SSDiskDB](/features/strings/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB HTTP API](/rest-api/)
