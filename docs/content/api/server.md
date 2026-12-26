---
title: "Server: JavaScript API"
description: "The server methods of the SSDiskDB client for JavaScript and TypeScript: stats, flushall, each with an example and its real answer."
keywords: ["SSDiskDB stats JavaScript","SSDiskDB flushall JavaScript"]
slug: /api/server/
sidebar_label: "Server"
sidebar_position: 16
---

<!-- Written by scripts/generate-js-api.mjs. Do not change it by hand. -->

Operations about the server as a whole. The two that delete everything ask for confirmation on the command line and in the dashboard, but not in an API call.

`db` is a [connected client](/api/client/).

## stats {#stats}

`stats()`

Reads the server's counters since it started.

**Answers:** An object of counters.

```js
await db.stats();
```

The answer is an object with `reads`, `writes`, `deletes`, `expiredKeys`, `cacheHits`, `cacheMisses`, `operationsPerSecond`, `activeConnections`, `bytesRead`, `bytesWritten`, `ttlCleanupRuns`, `ttlCleanupKeysDeleted`.

## flushall {#flushall}

`flushall()`

The same as flush.

**Answers:** undefined.

```js
await db.flushall();
```

```js title="Answer"
undefined
```
