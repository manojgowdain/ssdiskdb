---
title: "Run SSDiskDB with Docker Compose"
description: "Build SSDiskDB from its repository with Docker Compose, preserve its LevelDB data in a mounted volume, and check the dashboard endpoint."
keywords: ["run SSDiskDB with Docker","SSDiskDB Docker Compose","persistent LevelDB Docker volume","self-hosted Node.js database","how to run SSDiskDB in Docker","keep SSDiskDB data across container restarts"]
slug: /guides/how-to-run-ssdiskdb-with-docker/
sidebar_position: 7
---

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
