---
slug: run-ssdiskdb-on-a-vps
title: "Run SSDiskDB on a VPS: Sizing, Firewall, TLS and Service"
description: "Deploy SSDiskDB on a small VPS: size RAM and SSD, install with npm or Docker, open only needed ports, add TLS, run under systemd and keep off-site backups."
keywords: ["Redis alternative for VPS", "self-host key-value database VPS", "low-memory server database", "SSDiskDB systemd", "SSDiskDB Docker VPS"]
tags: [operations, tutorial]
authors: [ssdiskdb]
date: 2026-12-14
---

A VPS is where disk-first storage pays off most: memory is the expensive, scarce resource, SSD is plentiful. This guide deploys SSDiskDB on a small Linux VPS as a long-running service.

<!-- truncate -->

## Sizing {#sizing}

| Resource | What uses it |
| --- | --- |
| RAM | Node.js (~50–100 MB), LevelDB block cache (8 MiB default, `storage.cacheSize`), your record cache (`--cache`, `--cache-max-bytes`) |
| Disk | Your data, LevelDB compaction headroom (keep ~2× data size free), backups if stored locally |
| CPU | Serialization and compression; one or two vCPUs are plenty for most workloads |

A 1–2 GB VPS with a few tens of GB of SSD runs a multi-gigabyte data set comfortably.

## Install {#install}

**npm** (Node.js 20+):

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | bash   # or: sudo npm install -g @manojgowdain/ssdiskdb@0.5
```

**Docker Compose** (builds the image locally; data in `./ssdb-local-db` on the host):

```bash
curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash
```

## Create the account and register apps {#accounts}

```bash
sudo useradd --system --home /var/lib/ssdiskdb --create-home ssdiskdb
sudo -u ssdiskdb ssdiskdb credentials --username admin --password '…' --path /var/lib/ssdiskdb
sudo -u ssdiskdb ssdiskdb server add web --path /var/lib/ssdiskdb
```

## TLS {#tls}

Use certificates from your CA or Let's Encrypt (for example obtained with certbot for `db.example.com`) and pass them with `--tls-key` and `--tls-cert`; the dashboard then serves HTTPS and gRPC uses TLS.

## Run as a service {#service}

```ini
# /etc/systemd/system/ssdiskdb.service
[Unit]
Description=SSDiskDB
After=network-online.target

[Service]
User=ssdiskdb
EnvironmentFile=-/etc/ssdiskdb/env
ExecStart=/usr/bin/env ssdiskdb start --path /var/lib/ssdiskdb --tls-key /etc/ssdiskdb/key.pem --tls-cert /etc/ssdiskdb/cert.pem --cache 50000 --backup-dir /var/backups/ssdiskdb --backup-interval 360 --backup-keep 14
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now ssdiskdb
```

Put `SSDISKDB_BACKUP_PASSPHRASE` and `SSDISKDB_METRICS_TOKEN` in `/etc/ssdiskdb/env` (mode 600).

## Firewall {#firewall}

Open only what clients need: 8972 (gRPC) to your application servers, 8971 (dashboard) to your own IP or a VPN. Keep the Redis listener on localhost unless remote Redis clients need it (then add `--resp-password` and TLS).

## Off-site backups {#backups}

Copy `/var/backups/ssdiskdb/*.ssdbak` to object storage or another host on a schedule; they are encrypted when the passphrase is set.

## Limitations and considerations {#limitations}

A single VPS is a single point of failure. Know your restore time, and keep the last backup somewhere else.

## FAQ {#faq}

### Does `ssdiskdb` install the systemd unit?

No; the unit above is an example you create yourself.

### How do I check it is healthy?

`ssdiskdb health --path /var/lib/ssdiskdb` (exit code 0 when healthy) or `GET https://db.example.com:8971/health`.

## Related {#related}

- [Self-hosted Redis alternative](/blog/self-hosted-redis-alternative/)
- [Production configuration](/blog/ssdiskdb-production-configuration/)
- [Docker guide](/guides/how-to-run-ssdiskdb-with-docker/)
- [TLS guide](/guides/how-to-enable-tls/)

**Install:** `npm install -g @manojgowdain/ssdiskdb@0.5` — [GitHub](https://github.com/manojgowdain/ssdiskdb).
