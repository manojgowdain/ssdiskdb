---
title: "SSDiskDB TLS Configuration for Every Port"
description: "Configure TLS certificates for the SSDiskDB dashboard, HTTP API, gRPC and Redis protocol, including mutual TLS and the client options that verify the server."
keywords: ["SSDiskDB TLS","HTTPS for SSDiskDB dashboard","gRPC TLS database","RESP TLS certificate","enable HTTPS in SSDiskDB","configure mutual TLS for SSDiskDB gRPC"]
slug: /security/tls/
sidebar_position: 1
---

TLS options differ by listener. The dashboard accepts HTTPS key/certificate settings, gRPC accepts server credentials and optional mutual TLS, and the RESP listener can be configured with TLS and client-certificate verification.

## How it works {#how-it-works}

Load protected certificate files in the server process and pass them to the relevant listener API. For gRPC clients, configure a trusted root certificate and, when mTLS is required, the client key and certificate. Keep credentials outside source control.

## Example {#example}

```js
const db = await connect({ storagePath: "./data" });
await db.startDashboard(8971, {
  key: readFileSync("server-key.pem"),
  cert: readFileSync("server-cert.pem"),
});
```

## Limitations and trade-offs {#limitations}

HTTPS support does not add automatic HTTP-to-HTTPS redirects or certificate renewal. `ssdiskdb start --tls-key FILE --tls-cert FILE` (or `SSDISKDB_TLS_KEY`/`SSDISKDB_TLS_CERT`) serves the dashboard over HTTPS and gRPC over TLS with one certificate; for anything finer, use the programmatic API or a carefully configured reverse proxy. TLS protects data in transit only; use disk encryption for data at rest.

## Frequently asked questions {#faq}

### Does the dashboard support HTTPS? {#faq-1}

Yes, through `startDashboard(port, tlsOptions)` with key and certificate material.

### Does gRPC use TLS automatically? {#faq-2}

No. Configure server and client TLS explicitly.

## Related documentation {#related}

- [How to Enable TLS for SSDiskDB](/guides/how-to-enable-tls/)
- [SSDiskDB gRPC API](/grpc/)
- [Redis compatibility](/resp/)
- [SSDiskDB Security](/security/)
