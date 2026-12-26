---
title: "Use SSDiskDB in the Browser"
description: "Connect a web page to SSDiskDB over HTTPS with the browser build: allow your site on the server, use a separate API key, and know what is not safe."
keywords: ["SSDiskDB browser", "key-value database from the browser", "SSDiskDB CORS", "SSDiskDB Vite"]
slug: /browser/
sidebar_label: "Browser"
sidebar_position: 6
---

:::danger Everyone can read the API key
Anyone who opens the page can copy its API key and use it. In most applications the page should call **your own server**, and your server should call SSDiskDB. See [frameworks](/frameworks/).
:::

Connect from the page only for data that every visitor may read and change.

## Connect {#connect}

Vite, webpack and esbuild choose the browser build by themselves. It has no gRPC code, because browsers cannot open gRPC connections.

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect("ssdiskdb://<api-key>@db.example.com/public-app");
await db.incr("page:views");
```

| Address | Connection |
| --- | --- |
| `localhost` or `127.0.0.1` | HTTP |
| everything else | HTTPS |

Without a bundler setting, import `@manojgowdain/ssdiskdb/browser`.

## On the server {#server}

1. Allow the address of your page. On a 1.0 server, start it with `--cors-origins https://your.app`.
2. Create a server ID only for the browser, so its key opens nothing else.

## Different from Node.js {#differences}

- Bytes come back as `Uint8Array`, not `Buffer`.
- `type: "grpc"` is an error.
