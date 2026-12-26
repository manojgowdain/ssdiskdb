---
title: "Install SSDiskDB for JavaScript from npm or JSR"
description: "Install the SSDiskDB client from npm or JSR for Node.js, Bun, Deno and browsers, connect to a server and store your first key."
keywords: ["SSDiskDB npm", "SSDiskDB JSR", "install SSDiskDB JavaScript", "SSDiskDB TypeScript"]
slug: /install/
sidebar_label: "Install"
sidebar_position: 1
---

`@manojgowdain/ssdiskdb` connects your JavaScript or TypeScript code to an SSDiskDB server. It is written in TypeScript, has no native modules, and is only a client: it needs a running server.

## 1. Add the package {#package}

| Runtime | Command |
| --- | --- |
| [Node.js](/nodejs/) 20.19 or newer | `npm install @manojgowdain/ssdiskdb` |
| [Bun](/bun/) | `bun add @manojgowdain/ssdiskdb` |
| [Deno](/deno/) 2 | `deno add jsr:@manojgowdain/ssdiskdb` |

The same version is on [npm](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) and [JSR](https://jsr.io/@manojgowdain/ssdiskdb).

## 2. Have a server {#server}

If you do not have one yet, follow the [server installation guide](https://ssdiskdb.manojgowda.in/docs/guides/how-to-install-ssdiskdb/). Then allow your application on it:

```bash
ssdiskdb server add my-app
```

This prints an API key. `my-app` is your **server ID**: your application sees only the keys stored under it.

## 3. Connect {#connect}

Put the address in an environment variable, because it contains the API key:

```bash
export SSDISKDB_URL='ssdiskdb://<api-key>@localhost:8972/my-app'
```

```js runnable title="app.mjs"
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

await db.set("user:1", { name: "Asha" });
console.log(await db.get("user:1"));

await db.close();
```

```text output
{ name: 'Asha' }
```

Run it with `node app.mjs`.

## Next {#next}

- [Connect](/connect/): servers elsewhere, HTTPS and errors
- [Examples](/examples/): caching, sessions, queues and more
- [Frameworks](/frameworks/): Express, Fastify, Next.js, NestJS and Hono
- [Coming from 0.5?](/guides/upgrade-to-1-0/)
