---
title: "Upgrade a JavaScript App from SSDiskDB 0.5 to 1.0"
description: "Move a JavaScript app from SSDiskDB 0.5 to the 1.0 client: what changed, before and after code, how to test it and how to go back."
keywords: ["SSDiskDB upgrade 1.0", "SSDiskDB 0.5 to 1.0 JavaScript", "SSDiskDB migration"]
slug: /guides/upgrade-to-1-0/
sidebar_label: "Upgrade from 0.5 to 1.0"
sidebar_position: 1
---

In 0.5, one npm package was the database, the server and the client. In 1.0, the package is **only the client**. The server is a separate program.

## What changes for you {#node-sdk}

| In 0.5 you | In 1.0 |
| --- | --- |
| opened a folder in your program | [run a server and connect to it](#embedded), or [stay on 0.5](#stay) |
| connected to a server with `ssdiskdb://` on port 8971 | [use port 8972, or add a type](#address) |
| used the `ssdiskdb` command from npm | it comes with the server |
| called `multi` and `exec` | use [`atomic`](/api/transactions/#atomic) |

`set`, `get`, `hset`, `zset` and the other data methods keep their names and arguments.

`npm update` does not move you from 0.5 to 1.0 by itself. The 1.0 client also works with a 0.5 server, so you can change your application first and the server later.

## You connect to a server {#address}

`ssdiskdb://` meant HTTP in 0.5. In 1.0 it means gRPC, which has another port:

```js
// 0.5
const db = await connect("ssdiskdb://<api-key>@localhost:8971/my-app");

// 1.0, over gRPC
const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app");

// 1.0, still over HTTP
const db = await connect("ssdiskdb://<api-key>@localhost:8971/my-app", { type: "http" });
```

Addresses with `ssdiskdb+grpc://`, `ssdiskdb+http://` or `ssdiskdb+https://` do not change.

## You open a folder {#embedded}

```js
// 0.5: the database is inside your program
import SSDiskDB from "@manojgowdain/ssdiskdb";
const db = new SSDiskDB("./data");

// 1.0: your program connects to a server
import { connect } from "@manojgowdain/ssdiskdb";
const db = await connect(process.env.SSDISKDB_URL);
```

An application sees only the keys of its own [server ID](/install/#server). The keys of an embedded database belong to no server ID, so give them one first:

1. **Stop your application and copy the folder.** Work on the copy, and keep the original.
2. In a new folder, install 0.5 with `npm install @manojgowdain/ssdiskdb@0.5`, and run this on the copy. Use your own server ID instead of `my-app` (letters, numbers and `-`).

```js migrate title="move-keys.mjs"
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data-copy");
const keys = await db.keys();
for (const key of keys) await db.rename(key, `client:my-app:${key}`);
console.log(`${keys.length} keys moved to my-app`);
await db.close();
```

3. Start a 1.0 server on the copy, as in the [server upgrade guide](https://ssdiskdb.manojgowda.in/docs/guides/upgrade-to-1-0/), and allow `my-app` there. This gives you the API key.
4. Change your code as above, and check the data before you use it for real.

All data types and expiry times move with their keys.

## Check it {#check}

Run your tests with 1.0 and a copy of the data. These errors tell you what is left:

| Error says | Do this |
| --- | --- |
| that embedded mode was removed | the code still opens a folder: use `connect` with an address |
| `Could not connect` on port 8971 | change the port to 8972, or add `{ type: "http" }` |
| `multi() is not available in this client`, or `MULTI is not implemented by the gRPC transport yet` | replace `multi` and `exec` with `atomic` |

## Stay on 0.5 {#stay}

```bash
npm install @manojgowdain/ssdiskdb@0.5
```

This also takes you back after an upgrade. [The embedded database](/embedded/) describes it.
