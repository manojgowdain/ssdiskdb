---
slug: event-log-with-streams
title: "Persistent Event Logs with Streams in Node.js"
description: "Record and replay events in Node.js with SSDiskDB streams: append with xadd, read ranges with xrange, resume with xread, and stay within the size limits."
keywords: ["event log Node.js", "append-only log database", "streams xadd xread JavaScript", "persistent event stream Node.js", "audit log key-value database"]
tags: [data-structures, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

A stream is an append-only list of entries, each with an increasing ID. Unlike Pub/Sub, entries are stored, so a consumer that was offline can catch up. SSDiskDB streams are a lightweight way to keep an event log or audit trail next to your other data.

<!-- truncate -->

## The problem {#problem}

Pub/Sub messages vanish if nobody is listening. Logging events to files makes querying by time awkward.

## How it works {#how}

- `xadd(key, fields, id?)` appends an entry. Without an ID, SSDiskDB uses `<milliseconds>-<sequence>`; explicit IDs must increase.
- `xrange(key, start, end, count?)` reads entries between two IDs (`-` and `+` for the ends, `(` for exclusive).
- `xread({ key: lastId }, count?)` returns entries after `lastId`, which is how a consumer resumes.

## Implementation {#implementation}

```js runnable
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.xadd("audit", { actor: "ada", action: "login" }, "1000-0");
await db.xadd("audit", { actor: "ada", action: "update:invoice:7" }, "1000-1");
await db.xadd("audit", { actor: "lin", action: "login" }, "2000-0");

console.log((await db.xrange("audit", "-", "+")).length);
const sameMs = await db.xrange("audit", "1000", "1000");   // every entry in millisecond 1000
console.log(sameMs.map((entry) => `${entry.id} ${entry.fields.action}`));

let lastSeen = "1000-1";                                     // a consumer's saved position
const [{ entries }] = await db.xread({ audit: lastSeen });
console.log(entries.map((entry) => `${entry.id} ${entry.fields.actor}`));
await db.close();
```

```text output
3
[ '1000-0 login', '1000-1 update:invoice:7' ]
[ '2000-0 lin' ]
```

## Use cases {#use-cases}

Audit trails, activity feeds, change logs for syncing another system, replaying recent events after a restart.

## Advantages {#advantages}

Persistent, ordered and resumable from any ID; works locally, over HTTP RPC and gRPC.

## Limitations and considerations {#limitations}

- A stream is stored as one record and rewritten on every append: keep streams to thousands of entries and rotate them (for example one stream per day: `audit:2026-12-14`).
- No consumer groups, acknowledgements, blocking reads or trimming commands. Consumers store their own last ID.
- Streams are not available over the Redis protocol.

## Performance considerations {#performance}

Append cost grows with stream length because the record is rewritten; daily rotation keeps it flat.

## FAQ {#faq}

### How does a consumer resume after a restart?

Store the last processed ID (for example with `set("consumer:mailer", id)`) and pass it to `xread`.

### Can I expire old events?

Give the whole stream a TTL with `expire`, or rotate keys by period.

## Related {#related}

- [Streams documentation](/features/streams/)
- [Pub/Sub in JavaScript](/blog/pubsub-nodejs/)
- [Job queue with lists](/blog/simple-job-queue-nodejs/)

**Install:** `npm install @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
