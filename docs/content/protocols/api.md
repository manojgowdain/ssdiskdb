---
title: "SSDiskDB API Reference"
description: "Find SSDiskDB's local Node.js API and compare remote HTTP RPC and gRPC coverage, with examples and links to supported methods and transports."
keywords: ["SSDiskDB API","Node.js database API","SSDiskDB HTTP API","SSDiskDB gRPC methods","SSDiskDB API methods by transport","use SSDiskDB from a Node.js application"]
slug: /api/
sidebar_position: 1
---

The public Node.js client is the broadest SSDiskDB API. It includes String operations and local collection, expiration, scan, cache, and management features. Remote transports intentionally expose narrower method sets.

## How it works {#how-it-works}

Install the scoped package and call `connect` for a local LevelDB-backed client. A remote HTTP client uses the server's authenticated RPC endpoint; gRPC clients call typed RPCs or the generic `Call` RPC, which together cover the whole catalog except transactions and Pub/Sub. API signatures and response semantics are documented in the repository reference.

## Example {#example}

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data/app" });
try {
  await db.set("health:ready", true);
  console.log(await db.get("health:ready"));
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

Redis-inspired names do not guarantee Redis behavior. HTTP RPC is not REST, and remote methods such as Pub/Sub callbacks and lifecycle operations are not generally available. Check the transport summary for each method family.

## Frequently asked questions {#faq}

### Where is the complete method reference? {#faq-1}

See the repository's API reference and the in-site pages for major methods and data structures.

### Are all local methods available remotely? {#faq-2}

The data methods are, over both HTTP RPC and gRPC. Transactions and Pub/Sub are local-only. Unsupported operations reject rather than silently succeeding.

## Related documentation {#related}

- [SSDiskDB Node.js SDK](/sdks/nodejs/)
- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB Features](/features/)
