---
title: "How to Call the SSDiskDB HTTP API"
description: "Send an authenticated SSDiskDB HTTP RPC request with JSON arguments and server identity headers, then handle responses and errors safely."
keywords: ["how to use the SSDiskDB HTTP API","SSDiskDB HTTP RPC example","API key database request","Node.js HTTP database call","call SSDiskDB /api/rpc","send action and args to SSDiskDB"]
slug: /guides/how-to-use-http-api/
sidebar_position: 5
---

SSDiskDB's HTTP data interface is a JSON RPC endpoint, not generic REST. Requests specify an allowlisted action and an array of method arguments.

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

## Limitations and trade-offs {#limitations}

Do not embed API keys in browser code. Use HTTPS or a protected private network. This endpoint is not a public unauthenticated REST API, and methods requiring callbacks or lifecycle state are not available.

## Frequently asked questions {#faq}

### What JSON body does `/api/rpc` expect? {#faq-1}

An object with `action` and `args`, for example `{ action: "get", args: ["key"] }`.

### Can a browser call this API directly? {#faq-2}

Only if the deployment deliberately configures secure CORS and credential handling; never expose a server API key in client-side code.

## Related documentation {#related}

- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
- [SSDiskDB API Reference](/api/)
- [SSDiskDB gRPC API](/grpc/)
