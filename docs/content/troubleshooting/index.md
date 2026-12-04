---
title: "SSDiskDB Troubleshooting"
description: "Diagnose common SSDiskDB setup problems by checking TTL units, listener ports, remote identity, database path, and transport-specific TLS settings."
keywords: ["SSDiskDB troubleshooting","SSDiskDB connection errors","debug TTL expiration","gRPC setup issues","fix connection refused in SSDiskDB","debug SSDiskDB keys that do not expire"]
slug: /troubleshooting/
---

Start with the exact transport and error, then verify the database path, listener state, TTL unit, credentials, and TLS configuration. A connection error and an authorization denial usually occur at different stages.

## Browse troubleshooting pages {#browse}

- [Troubleshoot TTL Not Working in SSDiskDB](/troubleshooting/ttl-not-working/): Check SSDiskDB TTL units, sentinel values, record writes, database paths, and lazy expiration behavior when an expiring key appears persistent.
- [Troubleshoot SSDiskDB Connection Refused](/troubleshooting/connection-refused/): Diagnose refused SSDiskDB HTTP or gRPC connections by checking listener startup, host and port, container mapping, credentials, and TLS configuration.

## How it works {#how-it-works}

Use the TTL guide when a key lifetime looks wrong. For a refused network connection, confirm the listener host/port and network mapping. For an authenticated gRPC connection, also verify the registered identity and certificate trust.

## Limitations and trade-offs {#limitations}

This directory covers common setup-level issues. It is not a remote diagnostic service and does not provide production logs or an audit history.

## Frequently asked questions {#faq}

### What should I check first for `ECONNREFUSED`? {#faq-1}

Confirm the target process is listening at the configured host and port and that the connection is routed to it.

### What should I check if TTL returns `-1`? {#faq-2}

The record exists without expiration; verify the TTL option or call `expire`.

## Related documentation {#related}

- [Troubleshoot SSDiskDB Connection Refused](/troubleshooting/connection-refused/)
- [Troubleshoot TTL Not Working in SSDiskDB](/troubleshooting/ttl-not-working/)
- [SSDiskDB gRPC API](/grpc/)
- [SSDiskDB TLS and HTTPS Configuration](/security/tls/)
