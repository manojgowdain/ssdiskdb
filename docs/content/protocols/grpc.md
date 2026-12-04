---
title: "SSDiskDB gRPC API"
description: "Connect to SSDiskDB over authenticated gRPC, review its protobuf method coverage, configure TLS or mTLS, and understand transport limitations."
keywords: ["SSDiskDB gRPC","Node.js gRPC database","SSDiskDB protobuf API","gRPC database authentication","connect to SSDiskDB using gRPC","SSDiskDB gRPC client TLS setup"]
slug: /grpc/
sidebar_position: 2
---

SSDiskDB's gRPC service is defined in `proto/ssdiskdb.proto`. It offers authenticated request metadata and a smaller remote API than the local client; the browser dashboard remains HTTP.

## How it works {#how-it-works}

Start a gRPC listener, register the calling server identity and API key, then create a client using `grpcTarget`, `apiKey`, and `serverId`. Optional client TLS configuration is supplied with `grpcTls`; the server can also require client certificates.

## Example {#example}

```js
const db = await connect({
  grpcTarget: "localhost:8972",
  apiKey: process.env.SSDISKDB_API_KEY,
  serverId: "app-server",
});
try {
  await db.set("order:123", { state: "ready" });
} finally {
  await db.close();
}
```

## Limitations and trade-offs {#limitations}

The gRPC service has typed RPCs for String, bulk/batch, basic Hash and Sorted Set, scan, paginated key listing, metrics and flush calls, and a generic `Call` RPC for every other catalog operation (lists, sets, JSON, streams, geospatial and more). Transactions and Pub/Sub are not in the service. `ssdiskdb start --tls-key FILE --tls-cert FILE` serves gRPC over TLS. Insecure gRPC should not be exposed outside a trusted network.

## Frequently asked questions {#faq}

### Does gRPC expose the whole SSDiskDB API? {#faq-1}

Almost. Typed RPCs cover the common calls, and a generic `Call` RPC runs any other catalog operation by name. Transactions and Pub/Sub are local-only.

### Does gRPC use TLS by default? {#faq-2}

No. Configure server and client TLS explicitly before using the listener on an untrusted network.

## Related documentation {#related}

- [Connect to SSDiskDB Using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
- [SSDiskDB Protocols](/protocols/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [SSDiskDB API Reference](/api/)
