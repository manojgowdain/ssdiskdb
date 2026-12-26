---
title: "Connect to SSDiskDB from JavaScript"
description: "Connect a JavaScript or TypeScript app to SSDiskDB over gRPC, HTTP or HTTPS: address formats, options, one shared connection, errors and closing."
keywords: ["SSDiskDB connect", "SSDiskDB connection string JavaScript", "SSDiskDB gRPC Node.js", "SSDiskDB HTTPS"]
slug: /connect/
sidebar_label: "Connect"
sidebar_position: 2
---

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@localhost:8972/my-app");
```

`connect` checks the API key before it answers, so a wrong address or key fails here and not later.

## The address {#address}

`ssdiskdb://<api-key>@<host>:<port>/<server-id>` uses gRPC, the fastest way.

| Address | Connection |
| --- | --- |
| `ssdiskdb://<api-key>@localhost:8972/my-app` | this computer, not encrypted |
| `ssdiskdb://<api-key>@db.example.com/my-app` | TLS on port 443 |
| `ssdiskdb://<api-key>@10.0.0.5:8972/my-app` | TLS on that port |
| `ssdiskdb://<api-key>@10.0.0.5:8972/my-app?tls=false` | not encrypted, for a private network |

## HTTP or HTTPS {#http}

Use HTTPS when only web traffic gets through, for example behind Cloudflare. Keep the address and add `type`:

```js
const local = await connect("ssdiskdb://<api-key>@localhost:8971/my-app", { type: "http" });
const remote = await connect("ssdiskdb://<api-key>@db.example.com/my-app", { type: "https" });
```

The server's HTTP port is 8971; its gRPC port is 8972.

## One connection for the whole program {#share}

Connect once when the program starts and share that connection. It serves many requests at the same time. Connecting for every request is many times slower.

```js title="db.js"
import { connect } from "@manojgowdain/ssdiskdb";

export const db = await connect(process.env.SSDISKDB_URL);
```

```js
import { db } from "./db.js";

await db.get("user:1");
```

Close it when the program ends:

```js
process.once("SIGTERM", async () => {
  await db.close();
  process.exit(0);
});
```

## Errors {#errors}

A failed call throws an `Error`. The message says what went wrong and never contains the API key.

```js runnable
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(process.env.SSDISKDB_URL);
await db.set("name", "Asha");
try {
  await db.incr("name");
} catch (error) {
  console.log(error.message);
}
await db.close();
```

```text output
ERR value is not an integer or out of range
```

The client does not repeat a write whose result it did not receive, because the write may have happened.

To print an address in a log, hide its key first:

```js runnable
import { redactConnectionString } from "@manojgowdain/ssdiskdb";

console.log(redactConnectionString("ssdiskdb://secret-key@localhost:8972/my-app"));
```

## Values {#values}

- Strings, numbers, booleans, `null`, arrays and objects come back as you stored them.
- Bytes (`Buffer`, `Uint8Array`) stay bytes.
- A key that does not exist gives `undefined`.
- Times are in **milliseconds**.

All options of `connect` are in the [client reference](/api/client/).
