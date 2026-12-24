---
slug: nodejs-key-value-store
title: "Store and Retrieve Key-Value Data in Node.js"
description: "Use SSDiskDB as a persistent key-value store in Node.js: strings, JSON objects and Buffers, conditional writes, counters, bulk reads and writes, key scans."
keywords: ["Node.js key-value database", "persistent key-value storage", "JavaScript key-value store", "store JSON in Node.js database", "disk-based key-value store"]
tags: [tutorial, nodejs, data-structures]
authors: [ssdiskdb]
date: 2026-12-14
---

Key-value storage is the core of SSDiskDB: a key is a string, a value is any JSON value or binary data, and every write is durable on disk. This article covers the operations you use every day, and the ones that save round trips when you have many keys.

<!-- truncate -->

## The problem {#problem}

Many Node.js services need a small, fast, persistent store for things that do not deserve a SQL table: cached responses, feature flags, counters, tokens, user preferences. Files are awkward to update safely; a full database is overkill.

## How values are stored {#how}

Each key is one LevelDB record holding a small header (with the optional expiry time) and the value: JSON for normal values, raw bytes for `Buffer`s. Reads decode the same type you wrote.

## Implementation {#implementation}

### Basic reads and writes

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("config:theme", "dark");
await db.set("user:1", { name: "Ada", tags: ["admin"] });
await db.set("avatar:1", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
console.log(await db.get("config:theme"));
console.log(await db.get("user:1"));
console.log(await db.get("avatar:1"));
console.log(await db.exists("user:1"), await db.del("user:1"), await db.exists("user:1"));
await db.close();
```

```text output
dark
{ name: 'Ada', tags: [ 'admin' ] }
<Buffer 89 50 4e 47>
true 1 false
```

### Conditional writes and counters

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
console.log(await db.set("lock:report", "worker-1", { nx: true, ttl: 30_000 })); // only if absent
console.log(await db.set("lock:report", "worker-2", { nx: true }));             // already taken
console.log(await db.set("lock:report", "worker-1b", { xx: true, keepTtl: true }));
console.log(await db.incrby("downloads", 10), await db.decr("downloads"));
await db.close();
```

```text output
1
0
1
10 9
```

### Bulk operations and scanning

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.mset([["flag:beta", true], ["flag:dark", false], ["flag:new-ui", true]]);
console.log(await db.mget(["flag:beta", "flag:missing"]));

let cursor = "0";
const keys = [];
do {
  const page = await db.scanKeys({ cursor, match: "flag:*", count: 2 });
  keys.push(...page.keys);
  cursor = page.cursor;
} while (cursor !== "0");
console.log(keys.sort());
await db.close();
```

```text output
[ true, undefined ]
[ 'flag:beta', 'flag:dark', 'flag:new-ui' ]
```

`mset` and `batch` write in one LevelDB batch: all or nothing. `scanKeys` pages through keys without loading the whole keyspace.

## Use cases {#use-cases}

Feature flags, configuration, tokens and one-time codes, counters, cached API responses, small binary blobs such as thumbnails.

## Advantages {#advantages}

Durable writes, typed values (no string-only storage), atomic multi-key writes, and memory use independent of data size.

## Limitations and considerations {#limitations}

- Don't store `undefined`; convert `Date`, `Map` and class instances before storing.
- `keys()` reads the whole keyspace; use `scanKeys` in production code.

## Performance considerations {#performance}

Prefer `mget`/`mset` over loops of single calls, especially over a network transport.

## FAQ {#faq}

### What is the maximum value size?

There is no fixed limit, but values are read and written whole; keep them to kilobytes or a few megabytes.

### Are writes durable when `set` resolves?

Yes, they are in LevelDB's write-ahead log. See [durability](/architecture/storage-durability/).

## Related {#related}

- [Getting started](/blog/getting-started-with-ssdiskdb/)
- [Atomic transactions and compare-and-set](/blog/atomic-transactions-compare-and-set/)
- [Strings documentation](/features/strings/)
- [Batch operations](/features/batch-operations/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
