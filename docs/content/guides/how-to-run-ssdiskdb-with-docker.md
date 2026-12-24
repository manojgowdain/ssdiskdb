---
title: "How to Run SSDiskDB with Docker Compose"
description: "Run SSDiskDB with Docker Compose: build the image locally, keep data on a bind mount, set the admin account and cache with environment variables, and upgrade."
keywords: ["run SSDiskDB with Docker","SSDiskDB Docker Compose","persistent LevelDB Docker volume","self-hosted Node.js database","how to run SSDiskDB in Docker","keep SSDiskDB data across container restarts"]
slug: /guides/how-to-run-ssdiskdb-with-docker/
sidebar_position: 7
---

This page is about **0.5**. The 1.0 preview has a ready-made image: see [Install SSDiskDB 1.0](/guides/install-1-0/#docker).

The repository includes Docker configuration that builds SSDiskDB locally. Docker Compose can run the application while keeping its LevelDB directory on a mounted data volume. On Linux or macOS, `curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash` does all of the steps below, installing Docker first if it is missing.

## How it works {#how-it-works}

Clone the repository, build and start the Compose service, then verify the health route. Confirm the configured data directory maps to persistent storage before relying on container recreation or host maintenance.

## Example {#example}

```bash
git clone https://github.com/manojgowdain/ssdiskdb.git
cd ssdiskdb
docker compose up -d --build
curl -fsS http://127.0.0.1:8971/health
```

## Configure with environment variables {#environment}

Set these under `environment:` in `docker-compose.yml`:

| Variable | Effect |
| --- | --- |
| `SSDISKDB_USERNAME`, `SSDISKDB_PASSWORD` | Create the admin account on first start (never overwrites an existing one) |
| `SSDISKDB_CACHE_ENTRIES` | Most entries of the in-memory cache. In 1.0 it is on by default, within `SSDISKDB_MEMORY`; in 0.x it is off unless this is set |
| `SSDISKDB_MEMORY` | 1.0: the RAM limit for caches in bytes. By default an eighth of the container's memory limit (or of the machine), 16 to 256 MiB. See [all settings](/performance/#settings) |
| `SSDISKDB_PORT`, `SSDISKDB_DATA_DIR` | Dashboard port and data folder inside the container |
| `SSDISKDB_DURABILITY` | `sync` to fsync every write |
| `SSDISKDB_BACKUP_DIR`, `SSDISKDB_BACKUP_INTERVAL_MINUTES`, `SSDISKDB_BACKUP_KEEP` | Scheduled backups (mount the backup folder too) |
| `SSDISKDB_METRICS_TOKEN` | Bearer token for `/metrics` |

## Upgrade {#upgrade}

```bash
git pull
docker compose up -d --build
```

The data folder is a bind mount, so it survives the rebuild. Take a backup first; written inside the mounted folder, it lands on the host as `./ssdb-local-db/pre-upgrade.ssdbak` (move it somewhere safe):

```bash
docker compose exec ssdiskdb node dist/cjs/cli/index.js backup /data/ssdb-local-db/pre-upgrade.ssdbak --path /data/ssdb-local-db
```

The image runs the CLI as `node dist/cjs/cli/index.js`; there is no `ssdiskdb` command on its PATH.

## Limitations and trade-offs {#limitations}

The published setup is repository-based and does not imply a managed Docker image or multi-node deployment. Protect dashboard and gRPC listeners, create the admin account before first use, and use TLS/network controls before making ports externally reachable.

## Frequently asked questions {#faq}

### Does the Docker setup use SQLite? {#faq-1}

Not for data. SSDiskDB stores records in LevelDB under the mounted data folder. The same folder holds `ssdiskdb-config.sqlite` with accounts, allowed servers and dashboard sessions, so keep the whole volume.

### Will data survive a container rebuild? {#faq-2}

Only if the LevelDB path is mounted to persistent storage as configured by the Compose deployment.

## Related documentation {#related}

- [Persistent Storage for Node.js with SSDiskDB](/features/persistent-storage/)
- [SSDiskDB Dashboard](/dashboard/)
- [SSDiskDB Security](/security/)
- [SSDiskDB Architecture](/architecture/)
