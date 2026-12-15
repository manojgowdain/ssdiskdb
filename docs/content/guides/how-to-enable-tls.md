---
title: "How to Enable TLS and HTTPS for SSDiskDB"
description: "Serve the SSDiskDB dashboard over HTTPS and gRPC over TLS, secure the Redis-protocol listener, use mutual TLS, and configure clients to verify certificates."
keywords: ["enable TLS in SSDiskDB","SSDiskDB HTTPS setup","database TLS certificate configuration","gRPC mutual TLS","how to enable HTTPS in SSDiskDB","configure SSL certificates for SSDiskDB"]
slug: /guides/how-to-enable-tls/
sidebar_position: 6
---

TLS configuration depends on which SSDiskDB listener you use. This guide demonstrates dashboard HTTPS; gRPC and RESP expose their own TLS options and require matching client configuration where appropriate.

## How it works {#how-it-works}

Read a private key and certificate from protected files at runtime, then pass them to `startDashboard`. For gRPC use `privateKey` and `certChain` on the server and `grpcTls` on the client. Configure mutual TLS only when you can issue and validate client certificates.

## Example {#example}

```js
import { readFileSync } from "node:fs";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data" });
await db.startDashboard(8971, {
  key: readFileSync(process.env.SSDISKDB_TLS_KEY),
  cert: readFileSync(process.env.SSDISKDB_TLS_CERT),
});
```

## Limitations and trade-offs {#limitations}

The dashboard does not automatically redirect HTTP to HTTPS or renew certificates. Keep private keys out of Git and logs. Authentication and TLS solve different problems; use API keys and dashboard roles as appropriate too.

## Frequently asked questions {#faq}

### Does the CLI have a dashboard TLS flag? {#faq-1}

Yes. `ssdiskdb start --tls-key FILE --tls-cert FILE` (or `SSDISKDB_TLS_KEY`/`SSDISKDB_TLS_CERT`) serves the dashboard over HTTPS and gRPC over TLS with one certificate. Session cookies then carry `Secure`.

### Does SSDiskDB encrypt stored values? {#faq-2}

No. Client-side value encryption was removed. TLS protects transport; use disk or volume encryption for stored data.

## Related documentation {#related}

- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
- [SSDiskDB gRPC API](/grpc/)
- [Redis compatibility](/resp/)
