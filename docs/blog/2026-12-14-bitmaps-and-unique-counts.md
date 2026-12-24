---
slug: bitmaps-and-unique-counts
title: "Bitmaps and Unique Counts in Node.js with SSDiskDB"
description: "Track daily active users with bitmaps, combine days with bitwise AND and OR, and count unique visitors exactly in SSDiskDB, compared with Redis HyperLogLog."
keywords: ["bitmap analytics Node.js", "daily active users bitmap", "count unique visitors Node.js", "setbit bitcount bitop", "exact unique count database"]
tags: [data-structures, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

Two analytics patterns come up again and again: "did user N do X on day D?" and "how many distinct visitors?". Bitmaps answer the first compactly; exact-count sets answer the second. Both persist in SSDiskDB.

<!-- truncate -->

## Bitmaps {#bitmaps}

A bitmap is a string of bits addressed by offset. With user IDs as offsets, one bit per user per day records activity: a million users fit in 125 KB.

- `setbit(key, offset, 0|1)` and `getbit(key, offset)`
- `bitcount(key)` counts set bits
- `bitop("AND" | "OR" | "XOR", destination, keys)` combines bitmaps

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
for (const user of [1, 5, 9]) await db.setbit("active:2026-12-13", user, 1);
for (const user of [5, 9, 12]) await db.setbit("active:2026-12-14", user, 1);

console.log("active on the 14th:", await db.bitcount("active:2026-12-14"));
console.log("user 12 on the 13th:", await db.getbit("active:2026-12-13", 12));

await db.bitop("AND", "active:both-days", ["active:2026-12-13", "active:2026-12-14"]);
await db.bitop("OR", "active:either-day", ["active:2026-12-13", "active:2026-12-14"]);
console.log("both days:", await db.bitcount("active:both-days"), "either day:", await db.bitcount("active:either-day"));

await db.pfadd("visitors:2026-12-14", ["10.0.0.1", "10.0.0.2", "10.0.0.1"]);
await db.pfadd("visitors:2026-12-13", ["10.0.0.3", "10.0.0.2"]);
console.log("unique visitors over two days:", await db.pfcount(["visitors:2026-12-13", "visitors:2026-12-14"]));
await db.close();
```

```text output
active on the 14th: 3
user 12 on the 13th: 0
both days: 2 either day: 4
unique visitors over two days: 3
```

## Exact-count sets vs HyperLogLog {#pf}

SSDiskDB's `pfadd`, `pfcount` and `pfmerge` use Redis's names but store the **exact** members, so counts are exact and storage grows with the number of distinct members. Redis HyperLogLog uses a fixed ~12 KB with about 0.81% error. For millions of distinct members per key, a probabilistic structure (or a bitmap of numeric IDs) is more compact.

## Use cases {#use-cases}

Daily/weekly active users, feature adoption flags, retention cohorts (AND of two days), unique visitors for modest traffic.

## Limitations and considerations {#limitations}

- Bit offsets are limited to 2²⁶ (8 MB of bits) per key by default (`limits.maxBitOffset`).
- `bitfield` works on individual bits, not Redis's integer widths.
- Bitmaps and exact-count sets are not available over the Redis protocol.

## FAQ {#faq}

### How big is a bitmap?

One bit per offset up to the highest set offset: offset 1,000,000 needs about 125 KB.

### Are exact-count sets approximate?

No, they are exact; that is the difference from HyperLogLog.

## Related {#related}

- [Bit operations documentation](/features/bit-operations/)
- [Key-value basics](/blog/nodejs-key-value-store/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
