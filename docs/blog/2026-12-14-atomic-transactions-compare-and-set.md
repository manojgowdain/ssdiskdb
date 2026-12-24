---
slug: atomic-transactions-compare-and-set
title: "Atomic Transactions and Compare-and-Set in Node.js"
description: "Make multi-key writes all-or-nothing in Node.js with SSDiskDB atomic(): conditional checks, stock reservations and optimistic locking with cas() explained."
keywords: ["atomic transactions Node.js", "compare and set JavaScript", "conditional writes key-value", "optimistic locking database", "all or nothing batch write"]
tags: [tutorial, data-structures]
authors: [ssdiskdb]
date: 2026-12-14
---

Some writes must happen together or not at all: decrement stock **and** create the order; move money from one balance **and** into another. SSDiskDB's `atomic()` checks conditions and applies several writes as one LevelDB batch, and `cas()` gives you optimistic locking for single keys.

<!-- truncate -->

## The problem {#problem}

Two separate writes can be interrupted between them by a crash, and two concurrent requests can both read "1 item left" and both sell it.

## How it works {#how}

`atomic({ checks, operations })`:

1. Locks every key it checks or writes (other SSDiskDB operations on those keys wait).
2. Evaluates the checks (`exists`, or `equals` with deep equality).
3. Applies the operations in order to an in-memory view, so later ones see earlier ones.
4. Commits everything as one LevelDB write batch, or nothing if any check or operation fails.

## Implementation: reserving stock {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("stock:lamp", 1);

async function reserve(orderId) {
  const stock = await db.get("stock:lamp");
  if (!(stock > 0)) return { ok: false, reason: "sold out" };
  const result = await db.atomic({
    checks: [{ key: "stock:lamp", equals: stock }],          // nobody changed it meanwhile
    operations: [
      { type: "incr", key: "stock:lamp", by: -1 },
      { type: "set", key: `order:${orderId}`, value: { item: "lamp", status: "reserved" }, ttl: 15 * 60_000 },
      { type: "hincrby", key: "stats", field: "reservations", by: 1 }
    ]
  });
  return result.ok ? { ok: true } : { ok: false, reason: "conflict, retry" };
}

const results = await Promise.all([reserve("A1"), reserve("B2")]);
const reserved = results.filter((r) => r.ok).length;
const conflicts = results.filter((r) => r.reason === "conflict, retry").length;
console.log(`reserved: ${reserved}, conflicts: ${conflicts}`);
console.log(await db.get("stock:lamp"), await db.hget("stats", "reservations"));
await db.close();
```

```text output
reserved: 1, conflicts: 1
0 1
```

Both requests read `stock = 1`; only one atomic batch passes its check. Which
of the two wins depends on timing, so the code counts outcomes instead of
naming them.

## Implementation: optimistic locking with cas {#cas}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("doc:1", { version: 1, title: "Draft" });

async function rename(title) {
  for (;;) {
    const current = await db.get("doc:1");
    const next = { version: current.version + 1, title };
    if (await db.cas("doc:1", current, next)) return next;
  }
}

await Promise.all([rename("Final"), rename("Final v2")]);
console.log((await db.get("doc:1")).version);
await db.close();
```

```text output
3
```

No update is lost: the losing writer retries against the new value.

## Use cases {#use-cases}

Inventory and seat reservations, balances, unique usernames (`exists: false` check), idempotency keys, versioned documents.

## Advantages {#advantages}

All-or-nothing even across crashes, no lost updates, and it works over gRPC and HTTP, not only embedded.

## Limitations and considerations {#limitations}

- Covers string keys and hash fields. Lists, sets and sorted sets are not part of `atomic()`.
- It is not a general transaction: keys you only read *outside* the call are not locked. Put the condition in `checks`.
- `multi()`/`exec()` is a different, non-atomic API; prefer `atomic()`.

## Performance considerations {#performance}

About 6,800 atomic calls per second with one check and three writes, embedded on an NVMe laptop ([performance](/performance/)).

## FAQ {#faq}

### What happens on a crash in the middle?

LevelDB recovers a write batch completely or not at all.

### Is this the same as Redis MULTI/EXEC?

No. It is closer to WATCH + MULTI + EXEC in one call, with the checks evaluated under locks. See [transactions](/features/transactions/).

## Related {#related}

- [Transactions documentation](/features/transactions/)
- [Key-value basics](/blog/nodejs-key-value-store/)
- [Rate limiting](/blog/rate-limiting-nodejs/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
