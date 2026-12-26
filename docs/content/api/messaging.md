---
title: "Topics and Pub/Sub: JavaScript API"
description: "Send events and messages between programs in JavaScript: stored topics with consumer groups, live Pub/Sub messages, and request and reply."
keywords: ["SSDiskDB Pub/Sub JavaScript", "SSDiskDB topics", "Node.js consumer groups"]
slug: /api/messaging/
sidebar_label: "Topics and Pub/Sub"
sidebar_position: 17
---

| | Topics | Pub/Sub |
| --- | --- | --- |
| Messages are stored | yes | no |
| A program that was off | gets what it missed | has lost it |
| Use it for | orders, payments, audit logs | live updates |

## topic {#topic}

`topic(name)`

```js
const orders = db.topic("orders");
await orders.publish({ type: "created", id: 41 });

const consumer = orders.group("billing").consume(async (event) => {
  console.log(event.id, event.fields);
});
await consumer.stop();
```

`consume` makes the group if it is new, starting with new events, and marks each event as done after your function. If your function throws, the event stays pending. The [event log example](/how-to/nodejs/record-an-event-log/) is a complete program.

| Method of a topic | What it does |
| --- | --- |
| `publish(fields)` | adds an event and answers its ID |
| `range(start, end, count)`, `replay(date)` | reads old events |
| `length()` | the number of events |
| `trim({ maxlen })`, `trim({ maxage })` | removes old events |
| `group(name)`, `groups()` | one group, or information about all |

| Method of a group | What it does |
| --- | --- |
| `create(start)` | makes the group; `"0-0"` starts with the first event, `"$"` with new ones |
| `consume(handler, options)` | calls your function for every event |
| `read(consumer, options)`, `ack(ids)` | the same by hand |
| `pending()` | events that were read and not finished |
| `claimIdle(consumer, ms)` | takes over events of a worker that stopped |
| `setPosition(date)` | goes back to a time, or to an ID |
| `destroy()` | removes the group |

## publish {#publish}

`publish(subject, message)`

Sends text to everyone who listens now. Answers how many that were.

## subscribe {#subscribe}

`subscribe(subject, listener)`

Listens to a subject. In a subject, `*` stands for one part and `>` for all the rest.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

const subscription = await db.subscribe("news.*", (message, subject) => {
  console.log(`${subject}: ${message}`);
});
await new Promise((resolve) => setTimeout(resolve, 200)); // the subscription is starting

await db.publish("news.sport", "goal!");
await new Promise((resolve) => setTimeout(resolve, 200));
subscription.unsubscribe();

await db.close();
```

```text output
news.sport: goal!
```

## request {#request}

`request(subject, message, { timeoutMs }?)`

Sends a message and waits for one answer. The listener gets the address for its answer as the third argument:

```js
await db.subscribe("time", (message, subject, replyTo) => db.publish(replyTo, new Date().toISOString()));

console.log(await db.request("time", ""));
```

## psubscribe {#psubscribe}

`psubscribe(pattern, listener)`

Listens to all channels that match a Redis pattern, such as `news.*`. The listener gets `(channel, message)`.

## unsubscribe and punsubscribe {#unsubscribe}

`unsubscribe(channel?)` and `punsubscribe(pattern?)` stop listening to one, or to all without an argument.
