---
title: "Record an Event Log in Node.js"
description: "Record events in order in Node.js with an SSDiskDB topic, and let each service read them at its own speed without losing any."
keywords: ["event log Node.js", "event stream JavaScript", "consumer groups Node.js"]
slug: /how-to/nodejs/record-an-event-log/
sidebar_label: "Event log"
sidebar_position: 7
---

A topic keeps events in order. Each group of readers remembers where it stopped, so a service that was off catches up when it starts again.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const orders = db.topic("orders");
const billing = orders.group("billing");
await billing.create("0-0"); // read from the first event

await orders.publish({ type: "created", id: 41 });
await orders.publish({ type: "paid", id: 41 });

for (const event of await billing.read("worker-1")) {
  console.log(`${event.fields.type}: order ${event.fields.id}`);
  await billing.ack(event.id); // done with this one
}

console.log("stored:", await orders.length());
console.log("new for billing:", (await billing.read("worker-1")).length);

await db.close();
```

```text output
created: order 41
paid: order 41
stored: 2
new for billing: 0
```

## How it works {#how}

1. `publish` adds an event to the end.
2. `read` gives a group the events it has not seen. Another group, such as `shipping`, would get them all too.
3. `ack` says that an event is handled. Events without it stay pending, so another worker can take them over.

In a service that runs all the time, use `consume`: it waits for events and calls your function.

## Methods used {#methods}

[Topics](/api/messaging/#topic), or the plain [stream methods](/api/streams/)
