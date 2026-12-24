---
slug: self-hosted-redis-alternative
title: "A Self-Hosted Redis Alternative for VPS and Small Servers"
description: "Run a self-hosted, open-source Redis alternative on a VPS or small server: install SSDiskDB, start it with TLS, register apps, enable RESP2, schedule backups."
keywords: ["self-hosted Redis alternative", "Redis alternative for VPS", "Redis alternative for low-memory servers", "self-hosted caching database", "Redis alternative for startups"]
tags: [redis, operations]
authors: [ssdiskdb]
date: 2026-12-14
---

Small servers have more disk than memory. A 2 GB VPS might have 50 GB of SSD. Running an in-memory store there means sharing those 2 GB with your application; running a disk-first store means the data set can use the SSD while only a configurable cache uses RAM. This guide sets up SSDiskDB as a self-hosted server.

<!-- truncate -->

## The problem {#problem}

Managed caches are priced by memory, and self-hosted in-memory stores compete with your application for the same RAM. On low-memory servers that forces aggressive eviction or a bigger plan.

## How SSDiskDB runs as a server {#how}

`ssdiskdb start` opens a database folder and serves it over:

- a dashboard and HTTP RPC on port 8971,
- gRPC on port 8972 (the recommended transport for applications),
- optionally a RESP2 listener for Redis clients.

Applications are registered with `ssdiskdb server add`, which prints an API key; each application gets its own isolated namespace.

## Implementation {#implementation}

```bash
# 1. Install (Node.js 20+). The install script does the same on Linux and macOS:
#    curl -fsSL https://ssdiskdb.js.org/install.sh | bash
npm install -g @manojgowdain/ssdiskdb@0.5

# 2. Create the admin account (no default credentials exist)
ssdiskdb credentials --username admin --password 'a-long-unique-password' --path /var/lib/ssdiskdb

# 3. Register an application; the API key is printed once
ssdiskdb server add web-app --path /var/lib/ssdiskdb

# 4. Start with TLS, a 50,000-entry cache and backups every 6 hours (keep 14)
ssdiskdb start --path /var/lib/ssdiskdb \
  --tls-key /etc/ssdiskdb/key.pem --tls-cert /etc/ssdiskdb/cert.pem \
  --cache 50000 --cache-policy lfu \
  --backup-dir /var/backups/ssdiskdb --backup-interval 360 --backup-keep 14
```

The application connects over gRPC with its key:

```js
import { readFileSync } from "node:fs";
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(`ssdiskdb+grpc://${process.env.SSDISKDB_API_KEY}@db.example.com:8972/web-app`, {
  grpcTls: { rootCert: readFileSync("/etc/ssdiskdb/ca.pem") } // the CA that signed the server certificate
});
await db.set("hello", "world");
```

Docker users can run `curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash` instead; it builds the image locally and starts Docker Compose with the data folder bind-mounted. See [Docker](/guides/how-to-run-ssdiskdb-with-docker/).

## Keeping it running {#service}

`ssdiskdb` does not install a service. On Linux, a systemd unit keeps it running and restarts it after reboots:

```ini
# /etc/systemd/system/ssdiskdb.service
[Unit]
Description=SSDiskDB
After=network-online.target

[Service]
User=ssdiskdb
ExecStart=/usr/bin/env ssdiskdb start --path /var/lib/ssdiskdb --tls-key /etc/ssdiskdb/key.pem --tls-cert /etc/ssdiskdb/cert.pem
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

`SIGTERM` (what systemd sends on stop) closes the database cleanly.

## Redis clients {#redis}

Add `--resp-port 6380`. Bound to anything other than localhost, the listener requires `--resp-password` and TLS certificates. See [Redis compatibility](/resp/).

## Advantages {#advantages}

Open source (Apache-2.0), no default credentials, encrypted transports, per-application namespaces, built-in scheduled backups and a dashboard.

## Limitations and considerations {#limitations}

Single node: plan backups and a restore procedure rather than failover. One process owns the data folder. See [limitations](/architecture/limitations/).

## Performance considerations {#performance}

Over gRPC, each call pays a network round trip; batch with `mget`, `mset` or `atomic` where possible.

## FAQ {#faq}

### How much memory does the server need?

Node.js itself, LevelDB's block cache (8 MiB by default) and the record cache you configure. The data set lives on disk.

### How do I monitor it?

`ssdiskdb health`, `ssdiskdb info`, and Prometheus at `/metrics`. See [production configuration](/blog/ssdiskdb-production-configuration/).

## Related {#related}

- [Run SSDiskDB on a VPS](/blog/run-ssdiskdb-on-a-vps/)
- [Production configuration](/blog/ssdiskdb-production-configuration/)
- [Backups](/blog/backup-and-restore-ssdiskdb/)
- [Redis alternative](/redis-alternative/)

**Install:** `npm install -g @manojgowdain/ssdiskdb@0.5` — [installation guide](/guides/how-to-install-ssdiskdb/), [GitHub](https://github.com/manojgowdain/ssdiskdb).
