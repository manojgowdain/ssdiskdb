---
title: "Transactions in Node.js: Change Data Safely"
description: "Change several keys together in Node.js with SSDiskDB atomic(), only if nobody changed them first, and update one value safely with cas()."
keywords: ["Node.js key-value transaction", "compare and set JavaScript", "optimistic locking Node.js"]
slug: /examples/transactions/
sidebar_label: "Transactions"
sidebar_position: 8
---

`atomic` makes several changes together, or none of them. It can first check that the data is still what you expect.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

await db.set("stock:book", 1);

async function buy(customer) {
  for (;;) {
    const stock = await db.get("stock:book");
    if (stock === 0) return `${customer}: sold out`;
    const { ok } = await db.atomic({
      // Only if nobody bought one since we looked
      checks: [{ key: "stock:book", equals: stock }],
      operations: [
        { type: "set", key: "stock:book", value: stock - 1 },
        { type: "hset", key: "orders", field: customer, value: "book" }
      ]
    });
    if (ok) return `${customer}: bought`;
    // Someone was faster: look again
  }
}

console.log(await buy("asha"));
console.log(await buy("ravi"));

// For one value, cas() is enough
await db.set("title", "Draft");
console.log(await db.cas("title", "Draft", "Final"));
console.log(await db.cas("title", "Draft", "Other"));

await db.close();
```

```text output
asha: bought
ravi: sold out
true
false
```

## How it works {#how}

1. Read the data, and decide what to do.
2. `atomic` compares it with the checks. If they hold, it makes every change.
3. If a check fails, `ok` is `false` and nothing was written. Read again and repeat.

It works with string keys and hash fields. The client has `multi` and `exec` in its types, but they throw an error in 1.0: use `atomic`.

## Methods used {#methods}

[`atomic`](/api/transactions/#atomic), [`cas`](/api/transactions/#cas)
