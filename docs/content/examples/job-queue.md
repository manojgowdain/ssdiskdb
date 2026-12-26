---
title: "Build a Job Queue in Node.js"
description: "Run background jobs in Node.js with the SSDiskDB job queue: add jobs, process them, retry the ones that fail and keep them all after a restart."
keywords: ["job queue Node.js", "background jobs JavaScript", "BullMQ alternative"]
slug: /how-to/nodejs/build-a-job-queue/
sidebar_label: "Job queue"
sidebar_position: 3
---

Do slow work, such as sending email, outside the request. Jobs are on disk: they wait when no worker runs, and they are tried again when one fails.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const emails = db.queue("emails");

await emails.add({ to: "asha@example.com" });
await emails.add({ to: "ravi@example.com" }, { attempts: 3, backoff: 100 });

let failedOnce = false;
const worker = emails.process(async (job) => {
  if (job.data.to.startsWith("ravi") && !failedOnce) {
    failedOnce = true;
    throw new Error("mail server is busy");
  }
  console.log(`sent to ${job.data.to}`);
});

// Wait until everything is done
while ((await emails.counts()).completed < 2) {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
await worker.stop();
console.log("completed:", (await emails.counts()).completed);

await db.close();
```

```text output
sent to asha@example.com
sent to ravi@example.com
completed: 2
```

## How it works {#how}

1. `add` stores a job. Any program with the same server ID can add one.
2. `process` runs your function for each job. If it throws, the job failed.
3. `attempts: 3` tries up to three times, and `backoff` is the wait between them in milliseconds. A job without attempts left is kept as `dead`, so you can look at it.
4. If a worker crashes, another one gets the job after 30 seconds. So a job can run twice: make your function safe to repeat.

Run as many workers as you like. `worker.stop()` finishes the current job first.

## Methods used {#methods}

[Job queues](/api/queues/) has delays, priorities, schedules and rate limits.
