---
title: "SSDiskDB Guides"
description: "Follow source-verified SSDiskDB tutorials for installation, TTL expiration, Pub/Sub, gRPC, HTTP RPC, TLS, Docker, JSON, and application caching."
keywords: ["SSDiskDB tutorials","SSDiskDB how-to guides","Node.js database tutorials","LevelDB examples","how to use SSDiskDB in a Node.js application","SSDiskDB code examples by feature"]
slug: /guides/
---

These guides answer specific setup and development questions with code checked against SSDiskDB's public API. Each tutorial also calls out transport or persistence limits that affect the example.

## Browse guides pages {#browse}

- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/): Install SSDiskDB from npm, open a local LevelDB-backed directory, write and read a value, then close the client cleanly.
- [How to Set TTL in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/): Set a TTL in milliseconds, check remaining lifetime, update expiration, remove a TTL, and understand when SSDiskDB treats a key as expired.
- [How to Publish and Subscribe Messages in SSDiskDB](/guides/how-to-use-pubsub/): Subscribe to a local SSDiskDB channel, publish a message, unsubscribe cleanly, and understand process-local delivery and persistence limits.
- [Connect to SSDiskDB Using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/): Start the SSDiskDB gRPC listener, register a server identity, connect from Node.js with an API key, and add TLS before network exposure.
- [How to Call the SSDiskDB HTTP API](/guides/how-to-use-http-api/): Send an authenticated SSDiskDB HTTP RPC request with JSON arguments and server identity headers, then handle responses and errors safely.
- [How to Enable TLS for SSDiskDB](/guides/how-to-enable-tls/): Enable HTTPS for the dashboard or TLS for gRPC and RESP with protected certificate files, and understand listener-specific configuration and mTLS.
- [Run SSDiskDB with Docker Compose](/guides/how-to-run-ssdiskdb-with-docker/): Build SSDiskDB from its repository with Docker Compose, preserve its LevelDB data in a mounted volume, and check the dashboard endpoint.
- [How to Store JSON in SSDiskDB](/guides/how-to-store-json/): Write and read JSON-compatible values in SSDiskDB, use simple document paths with JSON methods, and avoid assuming RedisJSON compatibility.
- [How to Cache API Responses with SSDiskDB](/guides/how-to-use-ssdiskdb-as-cache/): Build a small persistent application cache with SSDiskDB, set expiration on entries, handle cache misses, and review invalidation limits.
- [How to Use Hashes in SSDiskDB](/guides/how-to-use-hashes/): Create field-oriented records with SSDiskDB hashes, set and retrieve individual fields, read a collection, and review supported transports and limits.

## How it works {#how-it-works}

Start with installation for a local LevelDB-backed client. Then choose a focused guide for TTL, data structures, Pub/Sub, gRPC, HTTP RPC, TLS, Docker, or a cache-aside pattern. Use the API reference to verify transport coverage.

## Limitations and trade-offs {#limitations}

Examples document implemented behavior only. There are no tutorials for unsupported features such as backups, MCP, distributed queues, replication, or a full REST resource API.

## Frequently asked questions {#faq}

### Are the tutorials generic Redis instructions? {#faq-1}

No. They are for SSDiskDB and note differences from Redis where relevant.

### Where can I see exact supported methods? {#faq-2}

Use the API directory and the repository API reference.

## Related documentation {#related}

- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
- [How to Set TTL in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/)
- [How to Publish and Subscribe Messages in SSDiskDB](/guides/how-to-use-pubsub/)
- [Connect to SSDiskDB Using gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/)
- [How to Enable TLS for SSDiskDB](/guides/how-to-enable-tls/)
- [How to Cache API Responses with SSDiskDB](/guides/how-to-use-ssdiskdb-as-cache/)
