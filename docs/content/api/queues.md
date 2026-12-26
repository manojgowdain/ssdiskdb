---
title: "Job Queues: JavaScript API"
description: "The SSDiskDB job queue for JavaScript: add jobs with delays, priorities, retries and schedules, process them, and look after failed ones."
keywords: ["SSDiskDB queue JavaScript", "Node.js job queue API"]
slug: /api/queues/
sidebar_label: "Job queues"
sidebar_position: 16
---

For a first program, see the [job queue example](/how-to/nodejs/build-a-job-queue/).

## queue {#queue}

`queue(name)`

Gives you a queue. It does not contact the server yet.

```js
const emails = db.queue("emails");
```

## Adding jobs {#add}

`add(data, options?)` stores a job and answers its ID.

```js
await emails.add({ to: "asha@example.com" });
await emails.add({ to: "asha@example.com" }, { delay: 60_000 });             // in a minute
await emails.add({ report: "daily" }, { repeat: { cron: "0 6 * * *" } });    // every day at 06:00 UTC
```

| Option | Meaning |
| --- | --- |
| `delay` | milliseconds before the job may run |
| `priority` | a lower number runs first |
| `attempts` | how often it may be tried (default 1) |
| `backoff` | the wait between attempts: milliseconds, or `{ type: "exponential", delay }` |
| `jobId` | your own ID; adding the same ID again adds nothing |
| `repeat` | `{ every: ms }` or `{ cron: "..." }`, with an optional `limit` |

## Working {#process}

`process(handler, options?)` runs your function for each job and returns a worker.

```js
const worker = emails.process(async (job, control) => {
  await control.progress(50);
  return "sent"; // kept as the job's result
}, { concurrency: 5 });

await worker.stop(); // finishes the current jobs first
```

| Option | Meaning |
| --- | --- |
| `concurrency` | jobs at the same time (default 1) |
| `visibility` | how long a job may take before another worker gets it (default 30,000 ms) |
| `worker` | the name of this worker |
| `onError` | called when the server cannot be reached; the worker tries again by itself |

For a job that takes longer, call `control.extend(ms)`.

## Looking after a queue {#manage}

| Method | What it does |
| --- | --- |
| `counts()` | the number of jobs in each state |
| `list(state, { start, count })` | jobs that are `waiting`, `delayed`, `active`, `completed` or `dead` |
| `get(id)` | one job, or `null` |
| `retry(id)` | puts a dead job back |
| `remove(id)`, `delete()` | removes a job, or the whole queue |
| `pause()`, `resume()` | stops and starts giving out jobs |
| `rateLimit({ max, per })` | at most `max` jobs every `per` milliseconds; `null` removes the limit |
| `keep({ completed, dead })` | how many finished jobs to keep |
| `repeats()` | the schedules |


```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const reports = db.queue("reports");
await reports.add({ month: "May" });
await reports.add({ month: "June" }, { delay: 60_000 });

const { waiting, delayed } = await reports.counts();
console.log({ waiting, delayed });

await db.close();
```

```text output
{ waiting: 1, delayed: 1 }
```

## Without process {#manual}

`reserve(worker, { count, visibility, block })` takes jobs. Finish each with `ack(id, result?)` or `fail(id, message)`. `extend(id, ms)` and `progress(id, value)` do the same as in a handler.
