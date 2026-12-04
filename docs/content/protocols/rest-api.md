---
title: "SSDiskDB HTTP API"
description: "Use SSDiskDB's HTTP JSON RPC carefully: learn its request shape, API-key headers, namespaced calls, supported methods, and why it is not REST."
keywords: ["SSDiskDB HTTP API","SSDiskDB REST API alternative","HTTP JSON RPC database","Node.js database HTTP endpoint","call SSDiskDB over HTTP","SSDiskDB HTTP API authentication headers"]
slug: /rest-api/
sidebar_position: 3
---

The HTTP interface accepts SSDiskDB-specific action/argument RPC requests. Although developers may search for a REST API, this endpoint is not a resource-oriented REST API and should be described as HTTP RPC.

## How it works {#how-it-works}

For remote access, send an API key and registered server ID with requests. Calls are dispatched through a server-side allowlist and non-Local requests are namespace-scoped. The dashboard also uses HTTP routes for its own UI and administration.

## Example {#example}

```js
await fetch("https://db.example.com/api/rpc", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-API-Key": process.env.SSDISKDB_API_KEY,
    "X-Server-Id": "app-server",
  },
  body: JSON.stringify({ action: "get", args: ["cart:42"] }),
});
```

## Limitations and trade-offs {#limitations}

Do not send credentials from browser JavaScript or expose this endpoint without network and TLS controls. HTTP does not preserve callback subscriptions or transaction state. The API is not OpenAPI-described, generic REST, or method-equivalent to the local client.

## Frequently asked questions {#faq}

### Is this a standard REST API? {#faq-1}

No. It is an SSDiskDB-specific JSON RPC endpoint that accepts an action and argument array.

### How is a remote call authorized? {#faq-2}

Remote calls require the registered API key and server ID headers; unregistered identities are denied.

## Related documentation {#related}

- [How to Call the SSDiskDB HTTP API](/guides/how-to-use-http-api/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB Protocols](/protocols/)
