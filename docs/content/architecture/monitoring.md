---
title: "SSDiskDB Monitoring"
description: "Inspect SSDiskDB's health endpoint and process-wide counters, learn what the dashboard reports, and identify monitoring and metrics features not implemented."
keywords: ["SSDiskDB monitoring","database runtime statistics","SSDiskDB health endpoint","Node.js LevelDB monitoring","monitor SSDiskDB reads and writes","which metrics does SSDiskDB expose"]
slug: /monitoring/
sidebar_position: 2
---

SSDiskDB provides a health endpoint and basic runtime counters that can help an operator confirm availability and observe broad database activity. It is not a complete observability suite.

## How it works {#how-it-works}

The dashboard shows cumulative database read/write counters from `stats()`. The service health route is available over HTTP. Integrate these signals with your process manager and external monitoring stack for alerting and uptime checks.

## Example {#example}

```js
const stats = await db.stats();
console.log({ reads: stats.reads, writes: stats.writes });
```

## Limitations and trade-offs {#limitations}

Metrics are process-wide, not per namespace. CPU, memory, disk-capacity, latency histograms, traces, Prometheus export, and persistent audit events are not provided as a complete built-in monitoring system.

## Frequently asked questions {#faq}

### Are counters separated by remote server ID? {#faq-1}

No. The current stats are process-wide.

### Does the dashboard include disk health and capacity? {#faq-2}

No. Use host-level monitoring for filesystem and process metrics.

## Related documentation {#related}

- [SSDiskDB Dashboard](/dashboard/)
- [SSDiskDB Performance](/performance/)
- [SSDiskDB Architecture](/architecture/)
