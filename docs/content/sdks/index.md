---
title: "SSDiskDB SDKs"
description: "Find supported SSDiskDB client packages for Node.js, JavaScript, and TypeScript, plus transport notes and integrations the project does not ship."
keywords: ["SSDiskDB SDKs","SSDiskDB Node.js client","JavaScript LevelDB SDK","TypeScript database package","which language SDKs does SSDiskDB support","install SSDiskDB JavaScript client"]
slug: /sdks/
---

The maintained client surface in this repository is a JavaScript/TypeScript package for Node.js, with npm and JSR package entry points. Network protocols do not imply that official client SDKs exist for other languages.

## Browse sdks pages {#browse}

- [SSDiskDB Node.js SDK](/sdks/nodejs/): Install the SSDiskDB Node.js package, open a LevelDB-backed local client, use its typed API, and learn the differences among remote transports.

## How it works {#how-it-works}

Install the npm package for Node.js or use the JSR package with Deno where its native LevelDB dependency is supported. Import `connect`, choose a local path or configured remote transport, and close clients when finished.

## Example {#example}

```js
import { connect } from "@manojgowdain/ssdiskdb";
const db = await connect({ storagePath: "./data" });
await db.set("hello", "world");
await db.close();
```

## Limitations and trade-offs {#limitations}

This repository does not ship official Python, Rust, Java, or Go SDKs, nor dedicated Express/Fastify plugins. gRPC can be called using generated clients, but that is not equivalent to a maintained language SDK or full API parity.

## Frequently asked questions {#faq}

### Is there a Python SDK? {#faq-1}

No official Python SDK is present in this repository.

### Is the Node.js package TypeScript-compatible? {#faq-2}

Yes. The package ships TypeScript declarations and supports JavaScript/TypeScript imports.

## Related documentation {#related}

- [SSDiskDB Node.js SDK](/sdks/nodejs/)
- [SSDiskDB API Reference](/api/)
- [SSDiskDB gRPC API](/grpc/)
- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
