---
title: "Does SSDiskDB Support HTTPS and TLS?"
description: "Yes: SSDiskDB serves its dashboard and HTTP API over HTTPS and gRPC over TLS when given a key and certificate; the Redis protocol supports TLS and mutual TLS."
keywords: ["does SSDiskDB support HTTPS","SSDiskDB TLS support","HTTPS database dashboard","gRPC TLS configuration","enable HTTPS for SSDiskDB dashboard","does SSDiskDB support mutual TLS"]
slug: /questions/does-ssdiskdb-support-https/
sidebar_position: 4
---

Yes. The dashboard API accepts TLS key and certificate configuration, and the gRPC and RESP listeners also have transport-specific TLS options. HTTPS/TLS is not enabled automatically by every startup path.

## How it works {#how-it-works}

Pass protected key and certificate material to the selected listener. gRPC client TLS uses its own `grpcTls` options; mutual TLS requires a trusted client CA and client credentials. A reverse proxy can terminate HTTPS if configured securely.

## Limitations and trade-offs {#limitations}

There is no automatic certificate issuance or renewal, nor an automatic redirect from HTTP to HTTPS. TLS protects a connection; it does not replace API-key authentication or dashboard authorization.

## Frequently asked questions {#faq}

### Is HTTPS enabled by default? {#faq-1}

No. Configure the dashboard TLS options or a protected reverse proxy.

### Does TLS encrypt stored LevelDB values? {#faq-2}

No. TLS protects data in transit. SSDiskDB no longer offers client-side value encryption; use disk or volume encryption for data at rest.

## Related documentation {#related}

- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [How to Enable TLS for SSDiskDB](/guides/how-to-enable-tls/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
