---
title: "Atomic Batches and Compare-and-Set in SSDiskDB"
description: "SSDiskDB transactions: all-or-nothing atomic() batches with conditions, compare-and-set, atomic counters and MULTI/EXEC, with exact guarantees and limits."
keywords: ["SSDiskDB transactions","atomic batch Node.js","compare and set LevelDB","conditional writes key-value","SSDiskDB cas","SSDiskDB atomic"]
slug: /features/transactions/
sidebar_position: 4
---

SSDiskDB offers four tools for writes that must not interleave or half-apply. They are **not** full ACID transactions across arbitrary reads and writes: the guarantees of each are listed below.

## atomic(): conditional multi-key batches {#atomic}

```js
const result = await db.atomic({
  checks: [
    { key: "stock:42", equals: 3 },         // value deep-equals 3
    { key: "order:7", exists: false }       // key must not exist
  ],
  operations: [
    { type: "incr", key: "stock:42", by: -1 },
    { type: "set", key: "order:7", value: { item: 42 }, ttl: 86_400_000 },
    { type: "hset", key: "user:1", field: "lastOrder", value: "order:7" },
    { type: "hincrby", key: "user:1", field: "orders" }
  ]
});
// { ok: true, results: [2, 1, 1, 1] }   or   { ok: false, failedCheck: 0, results: [] }
```

Operations: `set` (with `ttl` or `keepTtl`), `delete`, `incr` (`by`, default 1), `hset`, `hdel`, `hincrby`. Checks and operations address string keys, or hash fields with `field`.

**Guarantees**

- **All or nothing.** The operations are committed as one LevelDB write batch. If a check fails, or any operation fails (a non-integer `incr`, an invalid TTL), nothing is written. After a crash, LevelDB recovery restores either the whole batch or none of it.
- **Isolated per key.** Every checked or written key is locked for the whole call, so no other SSDiskDB operation in this process can change them between the checks and the commit.
- **Ordered.** Operations apply in order to an in-memory view, so later operations see earlier ones (`set` then `incr` on the same key).
- **Durable** according to [`storage.durability`](/architecture/storage-durability/).

**Not guaranteed**

- Keys outside the request are not locked; a read you made before calling `atomic()` may be stale. Put the condition in `checks` instead.
- Lists, sets, sorted sets and other types are not covered by `atomic()`.
- At most 10,000 checks and operations per call.

## cas(): compare-and-set {#cas}

```js
const current = await db.get("config:version");
const written = await db.cas("config:version", current, current + 1); // true or false
await db.cas("lock:job-7", undefined, "worker-3", { ttl: 30_000 });     // only if absent
```

`cas` stores the new value only if the current value deep-equals `expected` (or the key is absent when `expected` is `undefined`). It is `atomic()` with one check, so it has the same guarantees. Under contention exactly one writer wins; retry the losers in a loop.

## Atomic counters {#counters}

`incr`, `decr`, `incrby`, `decrby` and `hincrby` read and write under the key's lock; concurrent increments are never lost. `zincrby` does the same for sorted-set scores.

## batch() and mset() {#batch}

`batch([{ type: "set" | "delete", key, value?, ttl? }])` and `mset` write string keys in one LevelDB batch: all or nothing, with no conditions.

## MULTI / EXEC {#multi}

`multi()` queues every write until `exec()`; reads run at once. `watch()` aborts `exec()` if a watched string key changed. **Queued writes run one after another, not as one batch**: if one fails, the earlier ones stay applied, and there is no rollback. Prefer `atomic()` for new code. Over the Redis protocol, `MULTI`/`EXEC` are per connection with the same semantics, and `WATCH` is not supported.
