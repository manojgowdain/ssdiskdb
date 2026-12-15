---
title: "SSDiskDB Authentication, Roles and API Keys"
description: "How SSDiskDB authenticates: no default credentials, scrypt-hashed dashboard accounts with roles, sign-in throttling, per-application API keys and namespaces."
keywords: ["SSDiskDB authentication","database API key access control","dashboard role-based access","server identity authorization","configure SSDiskDB API authentication","restrict remote database access by server ID"]
slug: /security/authentication/
sidebar_position: 2
---

SSDiskDB separates dashboard login from application transport authorization. Dashboard users can have roles; remote HTTP and gRPC requests identify themselves with a registered server ID and API key.

## How it works {#how-it-works}

Register the expected caller in the database-owning server, retain its API key securely, then send the key and server ID with remote calls. Every remote caller is confined to its own namespace: `client:<server ID>:`, or `client:<IP address>:` when the request names no server ID. No remote caller reaches the root keyspace.

## Example {#example}

```js
const db = await connect({
  grpcTarget: "db.internal:8972",
  apiKey: process.env.SSDISKDB_API_KEY,
  serverId: "orders-service",
});
```

## Limitations and trade-offs {#limitations}

Dashboard role checks do not replace transport API-key validation. Passwords are stored as salted scrypt hashes, sessions are stored in the database folder's SQLite file, and repeated failed sign-ins are throttled (`429` with `Retry-After`). There is no audit log. Plan network controls and secret rotation for deployment.

## Frequently asked questions {#faq}

### Are dashboard accounts the same as API-key identities? {#faq-1}

No. Dashboard login and application transport authorization are separate authentication surfaces.

### What does the `Local` server identity mean? {#faq-2}

`Local` (or no server ID) means the caller has no named identity. The server then matches the API key against the caller's IP address registration, and scopes the caller to `client:<IP address>:`. It never grants access to the root keyspace.

## Related documentation {#related}

- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [SSDiskDB HTTP API](/rest-api/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB Dashboard](/dashboard/)
