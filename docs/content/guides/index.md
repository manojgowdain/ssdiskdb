---
title: "SSDiskDB Guides: Install, Cache, TLS, Migrate"
description: "Practical SSDiskDB guides: installation, caching API responses, TTLs, hashes, JSON, Pub/Sub, gRPC and HTTP access, TLS, Docker and migrating from Redis."
keywords: ["SSDiskDB tutorials","SSDiskDB how-to guides","Node.js database tutorials","LevelDB examples","how to use SSDiskDB in a Node.js application","SSDiskDB code examples by feature"]
slug: /guides/
---

These guides answer specific setup and development questions with code checked against SSDiskDB's public API. Each tutorial also calls out transport or persistence limits that affect the example.

## Browse guides pages {#browse}

- [Get Started with SSDiskDB in Python](/guides/get-started-python/): Install SSDiskDB and the Python client, register your app, then store, read, expire and count data from Python in five minutes, with asyncio and errors too.
- [Get Started with SSDiskDB in Go](/guides/get-started-go/): Install SSDiskDB and the Go client, register your app, then store, read, expire and count data from Go in five minutes, with typed values, errors and contexts.
- [SSDiskDB Connection Strings: HTTPS, HTTP, gRPC and Redis](/guides/connection-strings/): One server answers over HTTPS, HTTP, gRPC and the Redis protocol. Each connection string, which clients accept it, which ports and proxies it needs, and how to choose one.
- [Install SSDiskDB 1.0 (preview)](/guides/install-1-0/): Run the Rust engine with Docker or from source, connect an application, and manage the server from your own computer.
- [Upgrade from 0.5 to 1.0](/guides/upgrade-to-1-0/): Back up, copy the folder, start 1.0 on the copy, verify it, and go back if anything is wrong.
- [How to Install SSDiskDB: npm, Docker, Deno](/guides/how-to-install-ssdiskdb/): Install SSDiskDB from npm, with the install script on Linux and macOS, with Docker Compose or from JSR for Deno, then verify it and open your first database.
- [How to Migrate from Redis to SSDiskDB](/guides/migrate-from-redis/): Move a Redis app to SSDiskDB: check which commands it uses, point your Redis client at SSDiskDB, copy and verify data with TTLs, then adopt the native API.
- [How to Set a TTL on Keys in SSDiskDB](/guides/how-to-set-ttl-in-ssdiskdb/): Set, read, extend and remove key expiration in SSDiskDB with ttl options, expire, pexpire, persist and pttl, remembering that the Node.js API uses milliseconds.
- [Run SSDiskDB in the Background as a Service](/guides/run-in-background/): Keep SSDiskDB running after you close the terminal and after reboots with ssdiskdb service: systemd on Linux, launchd on macOS, a sign-in entry on Windows.
- [Back Up SSDiskDB to S3, R2, B2 or MinIO](/guides/backup-to-s3/): Take, schedule, encrypt and restore SSDiskDB backups, and keep copies in AWS S3, Cloudflare R2, Backblaze B2, Spaces, Wasabi or MinIO with least-privilege keys.
- [Upgrade Guide: SSDiskDB 0.4 to 0.5 Changes](/guides/upgrade-to-0-5/): What changes when upgrading SSDiskDB from 0.4 to 0.5: the one-time sorted-set index build, tie ordering, the SSDiskDB class, and how to go back to 0.4 safely.
- [How to Publish and Subscribe in SSDiskDB](/guides/how-to-use-pubsub/): Publish and subscribe to messages with SSDiskDB in Node.js: channels, glob patterns, unsubscribing, the dashboard Pub/Sub page and in-process delivery limits.
- [How to Connect to SSDiskDB over gRPC](/guides/how-to-connect-ssdiskdb-using-grpc/): Connect a Node.js application to an SSDiskDB server over gRPC: register the app, use an ssdiskdb+grpc URI with its API key, enable TLS and handle namespaces.
- [SSDiskDB HTTP API: Read and Write Data with curl](/rest-api/): Every operation at its own URL under /v1, with curl examples, sign-in, values, OpenAPI and HTTPS.
- [How to Call the SSDiskDB HTTP RPC API](/guides/how-to-use-http-api/): Call SSDiskDB over its HTTP RPC endpoint: authenticate with an API key and server ID, send operations as JSON, encode Buffers and handle errors and statuses.
- [How to Enable TLS and HTTPS for SSDiskDB](/guides/how-to-enable-tls/): Serve the SSDiskDB dashboard over HTTPS and gRPC over TLS, secure the Redis-protocol listener, use mutual TLS, and configure clients to verify certificates.
- [How to Run SSDiskDB with Docker Compose](/guides/how-to-run-ssdiskdb-with-docker/): Run SSDiskDB with Docker Compose: build the image locally, keep data on a bind mount, set the admin account and cache with environment variables, and upgrade.
- [How to Store JSON Objects in SSDiskDB](/guides/how-to-store-json/): Store JavaScript objects in SSDiskDB as JSON values or documents, update nested fields with dotted paths, and pick between JSON values, hashes and documents.
- [How to Cache API Responses with SSDiskDB](/guides/how-to-use-ssdiskdb-as-cache/): Use SSDiskDB as a persistent cache for API responses: the cache-aside pattern, cache keys, TTLs, invalidation on writes and enabling the in-memory hot layer.
- [How to Use Hashes in SSDiskDB (Examples)](/guides/how-to-use-hashes/): Step-by-step SSDiskDB hash examples: create a hash, read and update fields, count and increment, give fields their own TTL and delete a whole hash safely.

## How it works {#how-it-works}

Start with installation for a local LevelDB-backed client. Then choose a focused guide for TTL, data structures, Pub/Sub, gRPC, HTTP RPC, TLS, Docker, or a cache-aside pattern. Use the API reference to verify transport coverage.

## Limitations and trade-offs {#limitations}

Examples document implemented behavior only. There are no tutorials for unsupported features such as MCP, distributed queues, replication, or a full REST resource API. Longer tutorials are on the [blog](/blog/).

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
