---
title: "SSDiskDB Security: Access Control and TLS"
description: "SSDiskDB security overview: accounts and roles, API keys and namespaces, TLS for every transport, metrics protection, secure defaults and known security gaps."
keywords: ["SSDiskDB security","database API authentication","LevelDB TLS configuration","SSDiskDB access control","secure an SSDiskDB server","SSDiskDB authentication and TLS options"]
slug: /security/
---

SSDiskDB has separate security surfaces for dashboard accounts and sessions, remote API identities, and transport encryption (TLS). They are not interchangeable controls. There is no built-in dashboard login: the admin account is created first with the CLI or a one-time setup link.

## Browse security pages {#browse}

- [SSDiskDB TLS Configuration for Every Port](/security/tls/): Configure TLS certificates for the SSDiskDB dashboard, HTTP API, gRPC and Redis protocol, including mutual TLS and the client options that verify the server.
- [SSDiskDB Authentication, Roles and API Keys](/security/authentication/): How SSDiskDB authenticates: no default credentials, scrypt-hashed dashboard accounts with roles, sign-in throttling, per-application API keys and namespaces.

## How it works {#how-it-works}

Remote HTTP and gRPC clients use registered API keys and server IDs; new folders store only salted hashes of the keys ([how keys are stored](/security/authentication/#key-storage)). Dashboard accounts have role-based checks. gRPC, dashboard HTTPS, and RESP TLS are configured through their server APIs. Client-side value encryption was removed; protect stored data with disk encryption and file permissions.

## Limitations and trade-offs {#limitations}

The dashboard stores salted scrypt password hashes and throttles repeated failed sign-ins, and keeps an audit log of every change made through it ([Audit log](/dashboard/#audit)). Do not expose plaintext transports or administrative identities to untrusted networks.

## Frequently asked questions {#faq}

### Does API-key authorization replace TLS? {#faq-1}

No. Authentication identifies a caller; TLS protects data in transit. Use both where the network is not trusted.

### Does SSDiskDB provide a persistent security audit log? {#faq-2}

For the dashboard, yes: every change made through it, and every sign-in and sign-out, is written to its SQLite database before it runs, and admins read it on the [Audit log](/dashboard/#audit) page or at `GET /api/audit`. Failed sign-ins are throttled. Requests that applications make with their own API keys are not logged one by one; use the [request limits](/security/authentication/#request-limits) and metrics for those.

## Related documentation {#related}

- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
- [SSDiskDB Authentication and Access Control](/security/authentication/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB HTTP API](/rest-api/)
