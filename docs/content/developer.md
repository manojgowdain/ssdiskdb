---
title: "Manoj Gowda, the Developer Behind SSDiskDB"
description: "Who builds SSDiskDB: Manoj Gowda, a full-stack and DevOps team lead in Bengaluru who runs IoT data at scale, and the other open-source packages he maintains."
keywords: ["Manoj Gowda","SSDiskDB author","SSDiskDB developer","SSDiskDB maintainer","manojgowdain"]
slug: /developer/
sidebar_label: "Developer"
---

SSDiskDB is written and maintained by **Manoj Gowda** ([manojgowdain](https://github.com/manojgowdain) on GitHub), a software engineer and team lead in Bengaluru, India. This page says who he is, why SSDiskDB exists and where to reach him.

- Website: [manojgowda.in](https://manojgowda.in/)
- Blog and work: [manojgowda.iotkit.in](https://manojgowda.iotkit.in/)
- GitHub: [github.com/manojgowdain](https://github.com/manojgowdain)
- LinkedIn: [manojgowda.in/linkedin](https://manojgowda.in/linkedin)
- Email: [mail@manojgowda.in](mailto:mail@manojgowda.in)

## About {#about}

Manoj is a full-stack developer and DevOps engineer with more than two and a half years of experience building, shipping and running production systems: web, Android and React Native apps, desktop software and IoT and health-tech platforms. He designs REST and GraphQL APIs, backend services and data models, and deploys and operates them on AWS. He has delivered 30+ freelance projects and led 5+.

He is a **Team Lead at Skoegle IOT Innovations**, where his teams build products that collect and process real-time data from thousands of devices.

## Why SSDiskDB {#why-ssdiskdb}

Running backends for more than 20,000 IoT devices means a lot of data that has to be fast to read and must not disappear on a restart, but does not need to live in RAM. Keeping all of it in Redis gets expensive as it grows. SSDiskDB came from that question: which data really needs memory, and which can live on a fast SSD with a small cache in front? The idea is described in his post [SSDiskDB: Disk-Backed Caching for Node.js with SSD/NVMe](https://manojgowda.iotkit.in/blog/ssdiskdb-ssd-nvme-disk-backed-caching).

## Experience {#experience}

| Role | Company | When |
| --- | --- | --- |
| Team Lead | Skoegle IOT Innovations, Bengaluru | Sep 2026 – present |
| Software Engineer | Skoegle IOT Innovations, Bengaluru | Jan 2026 – Aug 2026 |
| Junior Software Engineer | Skoegle IOT Innovations, Bengaluru | Jan 2025 – Dec 2025 |
| Junior Software Engineer | TransFi India (remote) | Jun 2024 – Dec 2024 |
| Software Engineer Intern | Delbo Digital, Bangalore | Apr 2023 – Jan 2024 |
| Freelance Software Engineer | Domico (remote) | Freelance |

Highlights:

- Designed the system architecture of 5+ projects for scale, performance and cost, and owns them from planning to production support.
- Built MQTT data pipelines, REST APIs for hardware and GraphQL APIs for client apps; keeps 20,000+ IoT devices in production with Docker, zero-downtime CI/CD on GitHub Actions, AWS (EC2, RDS PostgreSQL, S3, VPC), Cloudflare and NGINX.
- Built fintech and crypto aggregation platforms at TransFi, and WalletExpress, an internal tool that saved 20+ hours a week.
- Studied Computer Science and Engineering at AMC Engineering College, Bengaluru (2024).

## Skills {#skills}

- **Frontend:** JavaScript, TypeScript, React, React Native, Next.js, Electron, Tailwind CSS
- **Backend:** Node.js, Bun, Express, Fastify, Python, MQTT, WebSockets, server-sent events
- **Databases:** PostgreSQL, MongoDB, Firebase; Sequelize, Mongoose, Drizzle ORM
- **DevOps and cloud:** Docker, Kubernetes, AWS, Cloudflare, NGINX, GitHub Actions, Vercel, Portainer

## Other open-source packages {#open-source}

| Package | What it does |
| --- | --- |
| [SSDiskDB](https://www.npmjs.com/package/@manojgowdain/ssdiskdb) | This database, with clients for [Python](https://pypi.org/project/ssdiskdb/) and [Go](https://pkg.go.dev/github.com/manojgowdain/ssdiskdb-go). |
| [PGbloom](https://www.npmjs.com/package/pgbloom) | Backend utilities built on the PostgreSQL database you already run, instead of adding Redis. |
| [toonkit](https://www.npmjs.com/package/toonkit) | Parse and serialize compact, typed TOON payloads for IoT and device communication, with HTTP-client and Express/Fastify integrations. |
| [fonotify](https://www.npmjs.com/package/fonotify) | "Fire once, notify once": minimal real-time notifications over server-sent events, with Redis for several instances. |

## Contact and contributing {#contact}

Questions and bug reports about SSDiskDB belong in [GitHub issues](https://github.com/manojgowdain/ssdiskdb/issues), where everyone can find the answer. For work and collaboration, write to [mail@manojgowda.in](mailto:mail@manojgowda.in) or use the form on [manojgowda.in/contact](https://manojgowda.in/contact).
