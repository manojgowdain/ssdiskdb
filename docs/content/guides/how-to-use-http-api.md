---
title: "How to Call the SSDiskDB HTTP RPC API"
description: "Call SSDiskDB over its HTTP RPC endpoint: authenticate with an API key and server ID, send operations as JSON, encode Buffers and handle errors and statuses."
keywords: ["how to use the SSDiskDB HTTP API","SSDiskDB HTTP RPC example","API key database request","Node.js HTTP database call","call SSDiskDB /api/rpc","send action and args to SSDiskDB"]
slug: /guides/how-to-use-http-api/
sidebar_position: 5
---

`/api/rpc` is the HTTP endpoint the native clients use: one URL, with the operation and its arguments in the body. For calls by hand, from curl or from a language without an SSDiskDB client, the [HTTP API](/rest-api/) under `/v1` is easier: one URL per operation, `GET` for reads and an OpenAPI description. Both run the same operations on the same data.

## How it works {#how-it-works}

Send `POST /api/rpc` with JSON content type, `X-API-Key`, and `X-Server-Id` headers. The server validates the identity, applies namespace scoping to supported operations, and returns a JSON result or an HTTP error.

## Example {#example}

```js
const response = await fetch("https://db.example.com/api/rpc", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": process.env.SSDISKDB_API_KEY,
    "X-Server-Id": "orders-service",
  },
  body: JSON.stringify({ action: "get", args: ["order:42"] }),
});
if (!response.ok) throw new Error(await response.text());
const { result } = await response.json();
```

## Buffers, missing values and errors {#encoding}

Arguments and results are JSON. Add `"wire": 2` to the request body to use the tagged encoding the official clients use: a Buffer is `{"$ssdb":"buffer","base64":"…"}` and a missing value (`undefined`) is `{"$ssdb":"undefined"}`. Without it, plain JSON is used.

| Status | Meaning |
| --- | --- |
| 200 | `{ "result": … }` |
| 400 | Invalid arguments or unknown operation (the message explains which) |
| 403 | API key and server ID do not match an allowed server, or the server is blocked |
| 500 | Unexpected server error |

## Limitations and trade-offs {#limitations}

Do not put API keys in browser code. Use HTTPS or a private network you trust. Publish and subscribe and maintenance operations are not available over HTTP.

## Frequently asked questions {#faq}

### What JSON body does `/api/rpc` expect? {#faq-1}

An object with `action` and `args`, for example `{ action: "get", args: ["key"] }`.

### Can a browser call this API directly? {#faq-2}

No. An API key in a web page can be copied by anyone, and SSDiskDB refuses requests a browser sends from another site. Call it from your backend.

## Related documentation {#related}

- [SSDiskDB HTTP API (/v1)](/rest-api/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
- [SSDiskDB API Reference](/api/)
- [SSDiskDB gRPC API](/grpc/)
