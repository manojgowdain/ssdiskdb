---
title: "SSDiskDB Node.js and TypeScript Native API"
description: "The native SSDiskDB API for Node.js and TypeScript, the recommended way to use SSDiskDB: install, open with new SSDiskDB() or connect(), and use every feature."
keywords: ["SSDiskDB Node.js SDK","SSDiskDB native API","TypeScript LevelDB client","Node.js persistent storage","new SSDiskDB","install the SSDiskDB TypeScript client"]
slug: /sdks/nodejs/
sidebar_position: 1
---

:::note
This page describes **0.5**: install it with `npm install @manojgowdain/ssdiskdb@0.5`. Without `@0.5` you get [1.0](/ssdiskdb-1-0/), which is a client only: it connects to a server and cannot open a folder.
:::

The native API is the recommended way to use SSDiskDB. It exposes every feature, has TypeScript declarations, and, embedded, needs no network hop.

## Install and open {#install}

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data/app", { cache: { enabled: true } });
await db.set("user:1", "Manoj");
console.log(await db.get("user:1"));
await db.close();
```

`new SSDiskDB(path?, options?)` opens the database in the background and every method waits for it; `await db.open()` surfaces open errors (such as a folder already locked by another process) early. `connect(path?, options?)` from earlier versions is equivalent and still supported:

```js
import { connect } from "@manojgowdain/ssdiskdb";
const db = await connect({ storagePath: "./data/app" });
```

Both accept the same options: `cache`, `ttl`, `storage` (durability, read-only, LevelDB tuning), `backup` (scheduled backups), `startDashboard`, `startGrpcServer`, `startRespServer`, and connection URIs for remote servers (`ssdiskdb+grpc://<key>@host:8972/<server-id>`).

## What you get {#features}

- Data structures: [strings](/features/strings/), [hashes](/features/hashes/), [lists](/features/lists/), [sets](/features/sets/), [sorted sets](/features/sorted-sets/), [JSON](/features/json/), [streams](/features/streams/), geo, bitmaps.
- [TTL](/features/ttl-expiration/) on any type; [transactions](/features/transactions/) (`atomic`, `cas`).
- [Cache control](/features/in-memory-cache/), [backups](/features/backup-restore/), [health, integrity and durability](/architecture/storage-durability/), [metrics](/monitoring/).

Maintenance methods (`backup`, `restore`, `health`, `info`, `checkIntegrity`, `setReadOnly`, …) exist only for local databases; on a remote connection they reject with a `TypeError`.

## One owner per folder {#owner}

A local database folder is locked by the process that opens it. Other processes use that process's gRPC/HTTP server, its RESP listener, or the CLI (which forwards to it).

## Connect to a server {#remote}

The same client connects to a running server over gRPC (the default), HTTP or HTTPS. Every method works the same way.

```js
import { connect } from "@manojgowdain/ssdiskdb";

const uri = `ssdiskdb://${process.env.API_KEY}@db.internal:8972/my-app`;
const db = await connect(uri);                                             // gRPC (1.0 default)
// connect("ssdiskdb://<api-key>@db.internal:8971/my-app", { type: "http" })   // HTTP
// connect("ssdiskdb://<api-key>@db.example.com/my-app", { type: "https" })    // HTTPS
// In a browser the default is HTTPS (HTTP for localhost); gRPC is refused there.
```

`my-app` is a server ID and the key is its API key: create both with `ssdiskdb server add my-app` on the database server. The client then works inside that server ID's namespace.

## Other languages {#languages}

There are official clients for [Python](/sdks/python/) and [Go](/sdks/go/). Any other language can use the [HTTP API](/rest-api/), [gRPC](/grpc/) or its usual Redis library over the [Redis protocol](/resp/). The [API reference](/api/) shows every operation in each of them.

## Related documentation {#related}

- [API reference](/api/)
- [Migrate from Redis](/guides/migrate-from-redis/)
- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
