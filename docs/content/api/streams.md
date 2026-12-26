---
title: "Streams: JavaScript API"
description: "The streams methods of the SSDiskDB client for JavaScript and TypeScript: xadd, xrange, xread, each with an example and its real answer."
keywords: ["SSDiskDB xadd JavaScript","SSDiskDB xrange JavaScript","SSDiskDB xread JavaScript"]
slug: /api/streams/
sidebar_label: "Streams"
sidebar_position: 12
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

A stream is a log that you append to. Each entry has an ID that grows with time, so a reader can continue where it stopped.

`db` is a [connected client](/api/client/). For a complete program, see [Event log](/how-to/nodejs/record-an-event-log/).

## xadd {#xadd}

`xadd(key, fields, id?)`

Appends an entry to a stream. Without an ID, or with *, the time is used.

**Answers:** The entry's ID.

```js
await db.xadd("events", { type: "login", user: "asha" }, "1700000000000-0");
```

```js title="Answer"
'1700000000000-0'
```

## xrange {#xrange}

`xrange(key, start?, end?, count?)`

Reads entries between two IDs; - and + are the first and last.

**Answers:** An array of { id, fields }.

```js
await db.xrange("events", "-", "+", 10);
```

```js title="Answer"
[ { id: '1-0', fields: { type: 'login' } }, { id: '2-0', fields: { type: 'order' } } ]
```

## xread {#xread}

`xread(streams, count?)`

Reads entries after an ID from one or more streams, as { stream: id }.

**Answers:** An array of { key, entries }.

```js
await db.xread({ events: "1-0" }, 10);
```

```js title="Answer"
[
  { key: 'events', entries: [ { id: '2-0', fields: { type: 'order' } } ] }
]
```
