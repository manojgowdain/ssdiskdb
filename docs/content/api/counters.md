---
title: "Counters: JavaScript API"
description: "The counters methods of the SSDiskDB client for JavaScript and TypeScript: incr, decr, incrby, decrby, each with an example and its real answer."
keywords: ["SSDiskDB incr JavaScript","SSDiskDB decr JavaScript","SSDiskDB incrby JavaScript","SSDiskDB decrby JavaScript"]
slug: /api/counters/
sidebar_label: "Counters"
sidebar_position: 3
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

Counters are string keys that hold a whole number. Each change is one atomic step, so no count is lost when many clients write at once.

`db` is a [connected client](/api/client/).

## incr {#incr}

`incr(key, amount?)`

Adds to a whole number, starting from 0. The amount is 1 unless given.

**Answers:** The new number.

```js
await db.incr("views");
```

```js title="Answer"
11
```

## decr {#decr}

`decr(key, amount?)`

Subtracts from a whole number, starting from 0.

**Answers:** The new number.

```js
await db.decr("views");
```

```js title="Answer"
9
```

## incrby {#incrby}

`incrby(key, amount)`

Adds an amount to a whole number.

**Answers:** The new number.

```js
await db.incrby("views", 5);
```

```js title="Answer"
15
```

## decrby {#decrby}

`decrby(key, amount)`

Subtracts an amount from a whole number.

**Answers:** The new number.

```js
await db.decrby("views", 5);
```

```js title="Answer"
5
```
