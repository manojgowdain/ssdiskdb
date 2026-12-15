---
title: "How to Connect to SSDiskDB over gRPC"
description: "Connect a Node.js application to an SSDiskDB server over gRPC: register the app, use an ssdiskdb+grpc URI with its API key, enable TLS and handle namespaces."
keywords: ["connect to SSDiskDB using gRPC","SSDiskDB gRPC connection guide","Node.js gRPC database client","gRPC API key authentication","configure SSDiskDB gRPC client","connect to a registered SSDiskDB gRPC server"]
slug: /guides/how-to-connect-ssdiskdb-using-grpc/
sidebar_position: 4
---

This walkthrough connects a Node.js application to an SSDiskDB gRPC listener. The remote identity and API key must be registered with the database-owning server before the handshake succeeds.

## How it works {#how-it-works}

Register an identity against the local data directory, start the gRPC service, then create a client using the exact server ID and key. Use TLS configuration on both ends when the connection crosses an untrusted network.

## Example {#example}

```bash
# On the database host
npx ssdiskdb server add app-server --path ./data
npx ssdiskdb start --path ./data --grpc-port 8972

// In the client application
const db = await connect({
  grpcTarget: "db.example.com:8972",
  apiKey: process.env.SSDISKDB_API_KEY,
  serverId: "app-server",
});
```

## Limitations and trade-offs {#limitations}

This example omits TLS for brevity; do not expose plaintext gRPC publicly. Every catalog method works over gRPC, through typed RPCs or the generic `Call` RPC. That includes `atomic()` and `cas()` for all-or-nothing writes. Publish and subscribe is not available over gRPC; use the [Redis protocol](/resp/) for it. The [gRPC reference](/grpc/) lists every RPC.

## Frequently asked questions {#faq}

### Why is the gRPC handshake denied? {#faq-1}

Check that the server ID and API key match a registration on the database-owning process.

### Can all Node.js client methods be called over gRPC? {#faq-2}

All data methods can, including `atomic()` and `cas()`. Publish and subscribe cannot; Redis clients can.

## Related documentation {#related}

- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
- [Troubleshoot SSDiskDB Connection Refused](/troubleshooting/connection-refused/)
