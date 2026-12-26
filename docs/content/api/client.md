---
title: "Client API: connect, Options and close"
description: "Connect to SSDiskDB from JavaScript: connect() and all its options, call(), streamScan(), errors, the other exports and the methods 1.0 does not have."
keywords: ["SSDiskDB connect options", "SSDiskDB client JavaScript"]
slug: /api/client/
sidebar_label: "Client"
sidebar_position: 20
---

## connect {#connect}

`connect(address, options?)`

Connects and checks the API key. The promise is rejected when the server cannot be reached or refuses the key.

```js
const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app", { requestTimeoutMs: 5_000 });
```

| Option | Meaning |
| --- | --- |
| `type` | `"grpc"` (default), `"http"` or `"https"`. In a browser the default is `"https"` |
| `requestTimeoutMs` | how long a call may take, in milliseconds |
| `grpcTls` | certificates for gRPC with TLS: `rootCert`, `privateKey`, `certChain` and `serverName` |
| `apiKey`, `serverId` | instead of writing them in the address |
| `grpcTarget`, `remoteUrl` | the server, when you pass only options and no address |

[Connect](/connect/) explains the addresses.

## close {#close}

`close()`

Closes the connection. A Node.js program does not end by itself while a gRPC connection is open.

## call {#call}

`call(operation, ...args)`

Runs any operation of the server by its name, including new ones that this version of the client has no method for.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

await db.set("user:1", "Asha");
console.log(await db.call("get", "user:1"));

await db.close();
```

```text output
Asha
```

## streamScan {#streamScan}

`streamScan(options?)`

Reads all string keys with their values, page by page, so a large database does not have to fit in memory. Options: `prefix`, and `limit` for the size of a page.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);

await db.mset([["user:1", "Asha"], ["user:2", "Ravi"], ["order:1", 25]]);

for await (const { key, value } of db.streamScan({ prefix: "user:" })) {
  console.log(key, value);
}

await db.close();
```

```text output
user:1 Asha
user:2 Ravi
```

## Other exports {#exports}

| Export | Meaning |
| --- | --- |
| `redactConnectionString(address)` | the address without its API key, for logs |
| `parseConnectionString(address, type?)` | the parts of an address |

## Not available in 1.0 {#unavailable}

These methods are in the types, but they always throw an error. They need a session on the server, and gRPC and HTTP calls do not have one:

| Method | Use instead |
| --- | --- |
| `multi`, `exec`, `discard`, `watch`, `unwatch` | [`atomic`](/api/transactions/#atomic), or `MULTI` with a [Redis client](https://ssdiskdb.manojgowda.in/docs/resp/) |
| `pubsubChannels`, `pubsubNumsub` | `PUBSUB` with a Redis client |

`new SSDiskDB(folder)` throws too: 1.0 is only a client. See [the embedded database](/embedded/).
