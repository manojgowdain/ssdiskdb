---
title: "SSDiskDB Node.js SDK"
description: "Install the SSDiskDB Node.js package, open a LevelDB-backed local client, use its typed API, and learn the differences among remote transports."
keywords: ["SSDiskDB Node.js SDK","JavaScript key-value database package","TypeScript LevelDB client","Node.js persistent storage","connect SSDiskDB from Node.js","install the SSDiskDB TypeScript client"]
slug: /sdks/nodejs/
sidebar_position: 1
---

The SSDiskDB Node.js package is the primary language SDK in this repository. It includes TypeScript declarations and a promise-based client for LevelDB-backed local storage plus selected remote transports.

## How it works {#how-it-works}

Install from npm, import `connect`, open a stable directory, and wrap client use in `try/finally` so the database closes cleanly. The JSR module is another package entry point; verify platform support for its native LevelDB dependency.

## Example {#example}

```bash
npm install @manojgowdain/ssdiskdb

import { connect } from "@manojgowdain/ssdiskdb";
const db = await connect({ storagePath: "./data/app" });
try {
  await db.set("user:42", { active: true });
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

A local client owns the LevelDB directory; do not open the same write path from independent processes. Remote HTTP and gRPC clients cover every data method; transactions and Pub/Sub are local-only.

## Frequently asked questions {#faq}

### Does the package include TypeScript types? {#faq-1}

Yes, the npm package declares TypeScript declaration entry points.

### Can I use the same local LevelDB path from multiple app workers? {#faq-2}

No. Use one process as owner and call it through an appropriate network transport.

## Related documentation {#related}

- [SSDiskDB SDKs](/sdks/)
- [SSDiskDB API Reference](/api/)
- [SSDiskDB Architecture](/architecture/)
- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
