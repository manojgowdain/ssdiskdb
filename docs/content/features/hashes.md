---
title: "Hashes in SSDiskDB: Fields, Counters, TTLs"
description: "SSDiskDB hashes store one record per field: set and read fields, atomic hmset, single-read hmget, field counters with hincrby, and a separate TTL per field."
keywords: ["SSDiskDB hashes","Node.js hash field storage","persistent JavaScript object fields","LevelDB hash API","how to use hset and hget in SSDiskDB","store hash fields in LevelDB"]
slug: /features/hashes/
sidebar_position: 7
---

A hash is a named set of fields. Each field is its own LevelDB record (`h:<name>:<field>`), so large hashes are cheap to update one field at a time.

## Methods {#methods}

| Method | Result |
| --- | --- |
| `hset(name, field, value, { ttl? })` | 1 |
| `hget(name, field)` | the value, or `undefined` |
| `hmset(name, { field: value, … }, { ttl? })` | number of fields written; **one atomic batch** |
| `hmget(name, [fields])` | values in order (`undefined` for missing), one storage read |
| `hgetall(name)` | `{ field: value }` |
| `hkeys(name)` / `hvals(name)` / `hlen(name)` | field names / values / count |
| `hexists(name, field)` | boolean |
| `hincrby(name, field, amount)` | new integer value (atomic) |
| `hdel(name, field)` | 1 if it existed, else 0 |

Field-level conditions and multi-key updates are available through [`atomic()`](/features/transactions/) (`hset`, `hdel`, `hincrby` operations with `field`).

## Example {#example}

```js
await db.hmset("profile:42", { role: "editor", team: "core" });
await db.hincrby("profile:42", "logins", 1);
await db.hmget("profile:42", ["role", "missing"]); // ["editor", undefined]
await db.hgetall("profile:42");                  // { logins: 1, role: "editor", team: "core" }
```

## Notes {#notes}

- Hash names may contain `:`; `hset("a:b", "c", 1)` and `hset("a", "b:c", 1)` are different records.
- A TTL applies per field. `expire(name, ms)` sets it on every field.
- Every method works locally, over HTTP RPC, gRPC and the Redis protocol (`HSET`, `HMGET`, `HINCRBY`, …).

## Related documentation {#related}

- [How to Use Hashes in SSDiskDB](/guides/how-to-use-hashes/)
- [Transactions](/features/transactions/)
- [String Key-Value API in SSDiskDB](/features/strings/)
