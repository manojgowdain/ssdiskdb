---
slug: simple-job-queue-nodejs
title: "Build a Simple Persistent Job Queue in Node.js"
description: "A small persistent FIFO job queue for Node.js with SSDiskDB lists: rpush and lpop, surviving restarts, retries, a dead-letter list, and the limits to know."
keywords: ["Node.js job queue", "persistent queue Node.js", "simple queue with lists", "FIFO queue database JavaScript", "background jobs without Redis"]
tags: [tutorial, nodejs, data-structures]
authors: [ssdiskdb]
date: 2026-12-14
---

Not every background task needs a full job system. For a few thousand pending jobs processed by one worker, a persistent list is enough: producers push to the end, the worker pops from the front, and anything still queued survives a restart. This article builds that with SSDiskDB lists and is explicit about where it stops being enough.

<!-- truncate -->

## The problem {#problem}

An in-memory array of jobs is lost on every restart. A dedicated queue (BullMQ, RabbitMQ, SQS) is more infrastructure than a small app needs.

## How it works {#how}

SSDiskDB lists support `rpush` (append), `lpop` (take from the front), `llen` and `lrange`. Each change is one atomic, durable write. There are no blocking pops, so the worker polls with a short delay when the queue is empty.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function enqueue(job) {
  return db.rpush("queue:email", [job]); // returns the new length
}

async function work(handler, { idleMs = 200, stopWhenEmpty = false } = {}) {
  for (;;) {
    const job = await db.lpop("queue:email");
    if (job === undefined) {
      if (stopWhenEmpty) return;
      await sleep(idleMs);
      continue;
    }
    try {
      await handler(job);
    } catch (error) {
      job.attempts = (job.attempts ?? 0) + 1;
      if (job.attempts < 3) await db.rpush("queue:email", [job]); // retry later
      else await db.rpush("queue:email:dead", [job]);              // give up
    }
  }
}

await enqueue({ to: "ada@example.com", template: "welcome" });
await enqueue({ to: "bad-address", template: "welcome" });
console.log("queued:", await db.llen("queue:email"));

await work(async (job) => {
  if (!job.to.includes("@")) throw new Error("invalid address");
  console.log("sent to", job.to);
}, { stopWhenEmpty: true });

console.log("dead letters:", (await db.lrange("queue:email:dead", 0, -1)).map((job) => job.to));
await db.close();
```

```text output
queued: 2
sent to ada@example.com
dead letters: [ 'bad-address' ]
```

## Use cases {#use-cases}

Sending emails or webhooks from a single service, resizing uploads, deferred cleanup tasks, anything where one worker process is enough.

## Advantages {#advantages}

Survives restarts, no extra service, retries and a dead-letter list in a few lines.

## Limitations and considerations {#limitations}

- **At-most-once on crash:** `lpop` removes the job before it is processed. If the worker crashes mid-job, that job is lost. For at-least-once delivery, move the job to an "in progress" hash with `atomic()` before processing and remove it afterwards.
- **One record per list:** SSDiskDB stores a list as one value that is rewritten on every push and pop, so keep queues to thousands of items, not millions.
- **No blocking pop:** workers poll.
- Several workers in different processes must go through one SSDiskDB server.

For large or distributed workloads, use a dedicated queue system.

## Performance considerations {#performance}

Each push or pop rewrites the list record; cost grows with queue length. Watch `llen` and alert when it grows.

## FAQ {#faq}

### Can several workers share the queue?

Yes, through one SSDiskDB server (gRPC): `lpop` is atomic per call, so two workers never get the same job.

### Can I schedule jobs for later?

Use a sorted set with the run time as the score and `zrangebyscore(name, "-inf", Date.now())` to find due jobs.

## Related {#related}

- [Lists documentation](/features/lists/)
- [Atomic transactions](/blog/atomic-transactions-compare-and-set/)
- [Leaderboards and sorted sets](/blog/leaderboard-with-sorted-sets/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
