---
title: "Distinct counters: JavaScript API"
description: "The distinct counters methods of the SSDiskDB client for JavaScript and TypeScript: pfadd, pfcount, pfmerge, each with an example and its real answer."
keywords: ["SSDiskDB pfadd JavaScript","SSDiskDB pfcount JavaScript","SSDiskDB pfmerge JavaScript"]
slug: /api/distinct-counters/
sidebar_label: "Distinct counters"
sidebar_position: 15
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

These operations count different values. They have the names of Redis's HyperLogLog, but the counts are exact, so a key grows with the number of values in it.

`db` is a [connected client](/api/client/). For a complete program, see [Unique visitors](/how-to/nodejs/count-unique-visitors/).

## pfadd {#pfadd}

`pfadd(key, values)`

Adds values to a distinct-value counter. Counts are exact, so it grows with the data, unlike Redis's HyperLogLog.

**Answers:** 1 if the count changed, otherwise 0.

```js
await db.pfadd("visitors", ["asha", "ravi"]);
```

```js title="Answer"
1
```

## pfcount {#pfcount}

`pfcount(keys)`

Counts distinct values across one or more counters.

**Answers:** The exact count.

```js
await db.pfcount(["visitors"]);
```

```js title="Answer"
2
```

## pfmerge {#pfmerge}

`pfmerge(destination, sources)`

Merges counters into destination.

**Answers:** The count of the merged counter.

```js
await db.pfmerge("week", ["monday", "tuesday"]);
```

```js title="Answer"
3
```
