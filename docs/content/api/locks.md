---
title: "Locks and Leader Election: JavaScript API"
description: "Let one program at a time do a piece of work in JavaScript: withLock, manual locks, limits for several holders, and electing a leader."
keywords: ["distributed lock Node.js", "leader election Node.js", "SSDiskDB lock"]
slug: /api/locks/
sidebar_label: "Locks and leaders"
sidebar_position: 18
---

Use a lock when several copies of your program run and only one of them should do something.

## withLock {#withLock}

`withLock(name, work, options?)`

Takes the lock, runs your function and gives the lock back, also when the function throws. It waits up to 10 seconds for a lock that is taken, then throws.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const result = await db.withLock("invoice:42", async () => {
  return "invoice sent";
});
console.log(result);

await db.close();
```

```text output
invoice sent
```

| Option | Meaning |
| --- | --- |
| `wait` | how long to wait for the lock (default 10,000 ms) |
| `ttl` | after how long a crashed program loses the lock (default 30,000 ms). It is renewed while your function runs |
| `limit` | how many may hold it at once (default 1) |
| `mode` | `"read"` holders share the lock; `"write"` (default) has it alone |

## lock {#lock}

`lock(name, options?)`

The same by hand.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const first = db.lock("import");
const second = db.lock("import");

console.log("first:", (await first.acquire()) !== null);
console.log("second:", (await second.acquire()) !== null);
await first.release();
console.log("second, later:", (await second.acquire()) !== null);
await second.release();

await db.close();
```

```text output
first: true
second: false
second, later: true
```

| Method | What it does |
| --- | --- |
| `acquire(wait?)` | takes the lock; `null` if it is taken |
| `renew(ttl?)` | keeps it longer; `null` if you lost it |
| `release()` | gives it back |
| `isValid(token)` | whether the token from `acquire` is still good |
| `info()` | who holds it |

:::note A lock can be lost
A program that hangs longer than `ttl` loses its lock and may not notice. For work that must never happen twice, send the lock's `token` along and refuse an older one.
:::

## electLeader {#electLeader}

`electLeader(group, { candidate, ttl, onChange }?)`

One of your programs is the leader. If it stops, another one takes over.

```js
const election = db.electLeader("nightly-report", {
  onChange: (isLeader) => console.log(isLeader ? "I lead" : "I do not lead")
});

if (election.isLeader) await makeReport();

await election.stop(); // step down
```
