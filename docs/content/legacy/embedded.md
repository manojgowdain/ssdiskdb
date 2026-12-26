---
title: "The Embedded Database (SSDiskDB 0.5)"
description: "Use SSDiskDB 0.5 as a database inside a Node.js program: install it, open a folder, set up the cache, share it, back it up and know its limits."
keywords: ["embedded database Node.js", "SSDiskDB 0.5", "LevelDB Node.js database"]
slug: /embedded/
sidebar_label: "Start here"
sidebar_position: 1
---

Version 0.5 can open a database folder **inside your Node.js program**, without a server. Version 1.0 cannot. There are no new features for 0.5, but it stays on npm.

For a new project, use [1.0 with a server](/install/).

## Install {#install}

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

Write `@0.5`: without it you get 1.0. It needs Node.js 20 or newer, and does not run embedded in Bun, Deno or browsers.

## Open a folder {#open}

```js legacy title="app.mjs"
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.open(); // shows a problem with the folder now

await db.set("user:1", { name: "Asha" }, { ttl: 60_000 });
console.log(await db.get("user:1"));

await db.close();
```

```text output
{ name: 'Asha' }
```

The data methods are those of the [API reference](/api/). [Job queues](/api/queues/), topics and [locks](/api/locks/) are only in 1.0.

## Keep often-read keys in memory {#cache}

The cache is off until you set it:

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", { cache: { enabled: true, maxEntries: 10_000 } });
await db.set("greeting", "hello");
console.log(await db.get("greeting"));
await db.close();
```

```text output
hello
```

## One program for each folder {#one}

Only one program can have a folder open. If several need the data, run the 0.5 server and connect to it:

```bash
npx ssdiskdb server add my-app
npx ssdiskdb start
```

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8971/my-app"); // HTTP in 0.5
```

## Back up {#backup}

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data");
await db.set("user:1", "Asha");
await db.backup("./today.ssdbak"); // while the database is in use
console.log(await db.get("user:1"));
await db.close();
```

```text output
Asha
```

Never copy the folder while a program has it open. Back up instead.

## Everything about 0.5 {#more}

- [Options](/legacy/options/): storage, cache, expiry
- [Methods](/legacy/methods/) that differ from 1.0
- [Server](/legacy/server/), [command line](/legacy/cli/) and [dashboard](/legacy/dashboard/)
- [Backups](/legacy/backup/)
- [From 0.3 or 0.4 to 0.5](/legacy/older-versions/)

[Upgrading](/guides/upgrade-to-1-0/) shows the way to 1.0.
