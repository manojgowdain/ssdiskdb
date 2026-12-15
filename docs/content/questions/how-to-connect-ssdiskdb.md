---
title: "How Do I Connect to SSDiskDB from My App?"
description: "Connect to SSDiskDB embedded with new SSDiskDB(), to a server over HTTP or gRPC with an API key, from Python or Go, or with any Redis client."
keywords: ["how to connect to SSDiskDB","SSDiskDB Node.js connection","connect to LevelDB database","remote SSDiskDB client","connect SSDiskDB from TypeScript","connect to SSDiskDB gRPC server"]
slug: /questions/how-to-connect-ssdiskdb/
sidebar_position: 6
---

For an application in the same Node.js process, install the package and call `connect` with a local storage path. For a remote connection, start a supported listener and supply the required credentials and identity.

## How it works {#how-it-works}

Local clients open the LevelDB directory directly and must be its only process owner. HTTP RPC and gRPC clients connect to a server process using a registered API key and server ID; their method coverage differs.

## Example {#example}

```js
import { connect } from "@manojgowdain/ssdiskdb";
const db = await connect({ storagePath: "./data" });
try {
  await db.set("hello", "world");
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

Do not open the same local LevelDB directory from multiple independent writers. Remote HTTP is SSDiskDB-specific RPC. Both it and gRPC run the operation catalog; transactions and Pub/Sub are local-only.

## Frequently asked questions {#faq}

### Which connection should I use for a single Node.js app? {#faq-1}

Use a local client with a dedicated storage directory.

### What do remote connections need? {#faq-2}

The listener must be running, and the client needs the registered API key and server ID.

## Related documentation {#related}

- [SSDiskDB Node.js SDK](/sdks/nodejs/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
