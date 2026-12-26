---
title: "Transactions: JavaScript API"
description: "The transactions methods of the SSDiskDB client for JavaScript and TypeScript: atomic, cas, each with an example and its real answer."
keywords: ["SSDiskDB atomic JavaScript","SSDiskDB cas JavaScript"]
slug: /api/transactions/
sidebar_label: "Transactions"
sidebar_position: 9
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

Both operations take one round trip and hold no lock while your code runs. If another client changed the data first, nothing is written and the answer says so.

`db` is a [connected client](/api/client/). For a complete program, see [Transactions](/examples/transactions/).

## atomic {#atomic}

`atomic(request)`

Applies several writes as one, only if every check holds. checks: { key, field?, equals } or { key, field?, exists }. operations: set, delete, incr, hset, hdel, hincrby.

**Answers:** { ok, results }, or { ok: false, failedCheck, results: [] } with nothing written.

```js
await db.atomic({ checks: [{ key: "stock", equals: 5 }], operations: [{ type: "incr", key: "stock", by: -1 }, { type: "set", key: "order:1", value: "reserved" }] });
```

```js title="Answer"
{ ok: true, results: [ 4, 1 ] }
```

## cas {#cas}

`cas(key, expected, value, options?)`

Writes a string key only if it still holds the expected value.

**Answers:** true if written, otherwise false.

```js
await db.cas("version", 1, 2);
```

```js title="Answer"
true
```
