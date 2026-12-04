---
title: "SSDiskDB CLI Reference"
description: "Install and use the SSDiskDB CLI to start services, manage credentials and identities, inspect TTL, and invoke allowlisted data methods."
keywords: ["SSDiskDB CLI","Node.js database CLI","ssdiskdb db call","SSDiskDB server management","how to start SSDiskDB from the command line","call an SSDiskDB API method from CLI"]
slug: /cli/
sidebar_position: 1
---

The `ssdiskdb` CLI provides local startup and management commands, TTL utilities, and allowlisted data method calls. Remote data operations require an API key and registered server identity.

## How it works {#how-it-works}

Use `ssdiskdb start` to open a local database and start the dashboard/gRPC listeners, optionally adding RESP. `db methods` lists callable operations; `db call` accepts a method name and one JSON array of arguments.

## Example {#example}

```bash
npx ssdiskdb start --path ./data --port 8971 --grpc-port 8972
npx ssdiskdb db call set '["cart:42",{"items":2}]' --path ./data
npx ssdiskdb ttl cart:42 --path ./data
```

## Limitations and trade-offs {#limitations}

There is no CLI for backup/restore, cluster management, replication, service restart, or arbitrary shell automation. Local start listeners may bind beyond loopback; protect network access and configure TLS/authentication before exposure.

## Frequently asked questions {#faq}

### Can the CLI call a remote database? {#faq-1}

Yes. `db call` supports HTTP or gRPC when supplied the API key and server ID.

### Does the CLI manage backups? {#faq-2}

No. There is no built-in backup or restore command.

## Related documentation {#related}

- [How to Install SSDiskDB for Node.js](/guides/how-to-install-ssdiskdb/)
- [SSDiskDB Dashboard](/dashboard/)
- [SSDiskDB API Reference](/api/)
- [SSDiskDB Protocols](/protocols/)
