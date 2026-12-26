---
title: "Bits: JavaScript API"
description: "The bits methods of the SSDiskDB client for JavaScript and TypeScript: setbit, getbit, bitcount, bitop and more, each with an example and its real answer."
keywords: ["SSDiskDB setbit JavaScript","SSDiskDB getbit JavaScript","SSDiskDB bitcount JavaScript","SSDiskDB bitop JavaScript"]
slug: /api/bits/
sidebar_label: "Bits"
sidebar_position: 14
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

These operations treat a string value as a row of bits, counted from 0.

`db` is a [connected client](/api/client/).

## setbit {#setbit}

`setbit(key, offset, bit)`

Writes one bit of a string value.

**Answers:** The bit that was there.

```js
await db.setbit("flags", 7, 1);
```

```js title="Answer"
0
```

## getbit {#getbit}

`getbit(key, offset)`

Reads one bit of a string value.

**Answers:** 0 or 1.

```js
await db.getbit("flags", 7);
```

```js title="Answer"
1
```

## bitcount {#bitcount}

`bitcount(key)`

Counts the bits that are 1.

**Answers:** The count.

```js
await db.bitcount("flags");
```

```js title="Answer"
1
```

## bitop {#bitop}

`bitop(operation, destination, keys)`

Combines keys bit by bit with AND, OR or XOR and stores the result.

**Answers:** The size of the result in bytes.

```js
await db.bitop("OR", "both", ["monday", "tuesday"]);
```

```js title="Answer"
1
```

## bitfield {#bitfield}

`bitfield(key, operations)`

Reads (GET), writes (SET) or adds to (INCRBY) single bits at given offsets. This is not Redis's typed BITFIELD.

**Answers:** One result per operation.

```js
await db.bitfield("flags", [{ operation: "GET", offset: 7 }, { operation: "SET", offset: 8, value: 1 }]);
```

```js title="Answer"
[ 1, 0 ]
```
