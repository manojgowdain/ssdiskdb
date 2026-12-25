---
title: "SSDiskDB Node.js Client: Install, Connect, Use"
description: "The SSDiskDB 1.0 client for Node.js, Bun and Deno: install it from npm or JSR, connect over gRPC, HTTP or HTTPS, use every operation, and move from 0.5."
keywords: ["SSDiskDB Node.js SDK","SSDiskDB npm","SSDiskDB TypeScript client","Node.js key value database client","SSDiskDB gRPC Node.js","install the SSDiskDB TypeScript client"]
slug: /sdks/nodejs/
sidebar_position: 1
---

The Node.js client connects your application to an SSDiskDB server over gRPC, or over HTTP or HTTPS if you ask for it. It has every data operation, TypeScript types, and no native modules. It also runs in Bun, Deno and browsers.

| Package | Version | Source | Works with |
| --- | --- | --- | --- |
| [`@manojgowdain/ssdiskdb` on npm](https://www.npmjs.com/package/@manojgowdain/ssdiskdb), [on JSR](https://jsr.io/@manojgowdain/ssdiskdb) | 1.0.0 | [`node-sdk/`](https://github.com/manojgowdain/ssdiskdb/tree/main/node-sdk) | SSDiskDB 0.5 servers and the [1.0 preview](/ssdiskdb-1-0/) |

:::note 1.0 is only a client
To open a database folder inside your Node.js process, or to install the 0.5 server and its `ssdiskdb` command from npm, use `@manojgowdain/ssdiskdb@0.5`: see [Version 0.5](#embedded).
:::

## Install {#install}

```bash
npm install @manojgowdain/ssdiskdb        # Node.js 20.19 or newer
bun add @manojgowdain/ssdiskdb            # Bun
deno add jsr:@manojgowdain/ssdiskdb       # Deno 2
```

You also need a running server: [install one](/guides/how-to-install-ssdiskdb/), then create a server ID and its API key there with `ssdiskdb server add my-app`.

## Connect {#connect}

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app");

await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 }); // expires after 30 minutes
console.log((await db.get("user:1")).name);                     // Asha
console.log(await db.incr("views"));                            // 1
await db.close();
```

`my-app` is the server ID. The client sees only the keys of that server ID's namespace.

| Address | Connection |
| --- | --- |
| `ssdiskdb://<api-key>@localhost:8972/my-app` | gRPC to this computer, not encrypted |
| `ssdiskdb://<api-key>@db.internal:8972/my-app` | gRPC with TLS. Add `?tls=false` for a private network without TLS |
| `ssdiskdb://<api-key>@db.example.com/my-app` | gRPC with TLS on port 443 |
| `ssdiskdb://…:8971/my-app` with `{ type: "http" }` | The HTTP API; the server's port is 8971 |
| `ssdiskdb://<api-key>@db.example.com/my-app` with `{ type: "https" }` | HTTPS, port 443 without a port |

```js
const overHttp = await connect("ssdiskdb://<api-key>@localhost:8971/my-app", { type: "http" });
const overHttps = await connect("ssdiskdb://<api-key>@db.example.com/my-app", { type: "https" });
```

The older forms `ssdiskdb+grpc://`, `ssdiskdb+http://` and `ssdiskdb+https://` still work. [Connection strings](/guides/connection-strings/) lists every form.

Open one connection when your application starts and share it. Connecting for every request is about [15 times slower](/architecture/benchmarks/#tips) than using an open connection.

## What you get {#features}

- Data types: [strings](/features/strings/), [hashes](/features/hashes/), [lists](/features/lists/), [sets](/features/sets/), [sorted sets](/features/sorted-sets/), [JSON](/features/json/), [streams](/features/streams/), [geospatial sets](/features/geospatial/) and [bitmaps](/features/bit-operations/).
- [Expiry](/features/ttl-expiration/) on any type, and [transactions](/features/transactions/) with `atomic` and `cas`.
- [Job queues](/features/job-queues/), [locks](/features/locks/), [rate limits](/features/rate-limiting/) and [Pub/Sub](/features/publish-subscribe/).

Backups, health and integrity checks belong to the server: use the [dashboard](/dashboard/) or the [CLI](/cli/).

## In a browser {#browser}

Bundlers pick the package's browser build. It uses HTTPS (HTTP for `localhost`), because browsers cannot open gRPC connections. On a 1.0 server, allow the page's address with `--cors-origins https://your.app`. Everyone who opens the page can read its API key, so give the browser a server ID of its own.

## Move from 0.5 {#upgrade}

| 0.5 | 1.0 |
| --- | --- |
| `connect("ssdiskdb://…:8971/my-app")` | `connect("ssdiskdb://…:8972/my-app")`, or keep 8971 and add `{ type: "http" }` |
| `new SSDiskDB("./data")`, `connect("./data")` | Run a server and connect to it, or stay on `@0.5` |
| `npx ssdiskdb start` | Comes with `@manojgowdain/ssdiskdb@0.5`, not with 1.0 |

`npm install` does not move a project from `^0.5.0` to 1.0 by itself. The [upgrade guide](/guides/upgrade-to-1-0/#node-sdk) has more examples.

## Version 0.5: a database inside your process {#embedded}

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data/app", { cache: { enabled: true } });
await db.set("user:1", "Asha");
console.log(await db.get("user:1"));
await db.close();
```

`new SSDiskDB(path?, options?)` opens the folder in the background and every method waits for it; `await db.open()` shows open errors early. The options are `cache`, `ttl`, `storage`, `backup`, `startDashboard`, `startGrpcServer` and `startRespServer`: see the [reference](/reference/).

One process owns a folder at a time. Other programs use that process's server, or the CLI. Maintenance methods such as `backup`, `restore`, `health` and `checkIntegrity` exist only on a local database.

## Other languages {#languages}

There are clients for [Python and Go, and for Rust and Java from source](/sdks/). Any other language can use the [HTTP API](/rest-api/), [gRPC](/grpc/) or its usual Redis library over the [Redis protocol](/resp/).

## Related documentation {#related}

- [API reference](/api/)
- [Connection strings](/guides/connection-strings/)
- [Migrate from Redis](/guides/migrate-from-redis/)
- [How to install the server](/guides/how-to-install-ssdiskdb/)
