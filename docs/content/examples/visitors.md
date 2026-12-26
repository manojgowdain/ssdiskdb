---
title: "Count Unique Visitors in Node.js"
description: "Count unique visitors by day in Node.js with SSDiskDB, and count several days together without counting anyone twice."
keywords: ["count unique visitors Node.js", "distinct count JavaScript", "HyperLogLog Node.js"]
slug: /how-to/nodejs/count-unique-visitors/
sidebar_label: "Unique visitors"
sidebar_position: 6
---

A distinct counter counts every visitor once, however often they come back.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

await db.pfadd("visitors:monday", ["asha", "ravi", "mei", "asha"]);
await db.pfadd("visitors:tuesday", ["asha", "lena"]);

console.log("Monday:", await db.pfcount(["visitors:monday"]));
console.log("Tuesday:", await db.pfcount(["visitors:tuesday"]));
console.log("Both days:", await db.pfcount(["visitors:monday", "visitors:tuesday"]));

await db.close();
```

```text output
Monday: 3
Tuesday: 2
Both days: 4
```

## How it works {#how}

1. Use one key for each day.
2. `pfadd` ignores someone it already counted.
3. `pfcount` with several keys counts Asha once, although she came on both days.

If you also need to know who came, use a [set](/api/sets/).

## Methods used {#methods}

[`pfadd`](/api/distinct-counters/#pfadd), [`pfcount`](/api/distinct-counters/#pfcount)
