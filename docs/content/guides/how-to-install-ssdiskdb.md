---
title: "How to Install SSDiskDB for Node.js"
description: "Install SSDiskDB from npm, open a local LevelDB-backed directory, write and read a value, then close the client cleanly."
keywords: ["install SSDiskDB","SSDiskDB npm install","Node.js LevelDB database setup","install TypeScript key-value database","how to install SSDiskDB with npm","first SSDiskDB Node.js connection"]
slug: /guides/how-to-install-ssdiskdb/
sidebar_position: 1
---

This guide installs the Node.js package and runs a minimal local database example. SSDiskDB opens an embedded LevelDB directory in the application process; the install does not start a hosted database service.

To run SSDiskDB as a server with its dashboard instead, use the installer script (`curl -fsSL https://ssdiskdb.js.org/install.sh | bash`), Docker Compose, or the Docker installer script. [Install and run](/reference/#installation) compares every method.

## How it works {#how-it-works}

Use a supported Node.js environment, install the package, select a stable data path, and ensure the client is closed during orderly application shutdown. Existing records remain in that directory when it is reopened.

## Example {#example}

```bash
npm install @manojgowdain/ssdiskdb
```

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data/ssdiskdb" });
try {
  await db.set("hello", { message: "world" });
  console.log(await db.get("hello"));
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

The local path must be writable and owned by one process. If you need a separate service, explicitly start a supported listener and secure it; the default install is an embedded database, not a cloud endpoint.

## Frequently asked questions {#faq}

### Which package manager can install it? {#faq-1}

The supported package entry points include npm and JSR; the guide above uses npm.

### Where is data stored? {#faq-2}

In the directory passed as `storagePath`, or the library's configured default when no path is specified.

## Related documentation {#related}

- [SSDiskDB Node.js SDK](/sdks/nodejs/)
- [LevelDB Storage in SSDiskDB](/features/leveldb-storage/)
- [Run SSDiskDB with Docker Compose](/guides/how-to-run-ssdiskdb-with-docker/)
