---
title: "SSDiskDB Protocols"
description: "Compare SSDiskDB's HTTP RPC, gRPC, and limited RESP2 surfaces, including authentication, supported method differences, TLS options, and limitations."
keywords: ["SSDiskDB protocols","SSDiskDB gRPC API","SSDiskDB HTTP RPC","SSDiskDB RESP2 listener","which protocols does SSDiskDB support","connect to SSDiskDB over gRPC or HTTP"]
slug: /protocols/
---

SSDiskDB has several network interfaces, but they are adapters over its embedded database rather than interchangeable clients with full feature parity. Choose a transport based on the methods, authentication, and deployment model you need.

## How it works {#how-it-works}

HTTP RPC uses an SSDiskDB-specific action/argument request. gRPC uses the checked-in Protocol Buffers contract and authenticated metadata. The optional RESP listener accepts a limited RESP2 command subset; it is not a full Redis server.

## Limitations and trade-offs {#limitations}

There is no REST resource API, MCP server, RESP3 support, or shared method parity across transports. The embedded LevelDB directory remains owned by one server process. Review each transport page before exposing it to a network.

## Frequently asked questions {#faq}

### Does SSDiskDB expose a standard REST API? {#faq-1}

No. Its HTTP endpoint is an SSDiskDB-specific JSON RPC interface, not a general REST resource API.

### Can I use a Redis client against SSDiskDB? {#faq-2}

Only clients compatible with the implemented limited RESP2 subset may work; full Redis command and protocol compatibility is not claimed.

## Related documentation {#related}

- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB RESP2 Listener](/resp/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
