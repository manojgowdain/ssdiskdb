---
title: "SSDiskDB Dashboard"
description: "Explore SSDiskDB's authenticated dashboard, paginated key browser, role-aware data operations, server management, and metrics limitations."
keywords: ["SSDiskDB dashboard","Node.js database web dashboard","SSDiskDB key explorer","database operations UI","open the SSDiskDB dashboard","inspect LevelDB keys in SSDiskDB"]
slug: /dashboard/
sidebar_position: 2
---

The dashboard is an HTTP UI served by the application process. It offers authentication, key paging and filters, an allowlisted Data Operations panel, server management, and basic process-wide database counters.

## How it works {#how-it-works}

Start it through `connect({ startDashboard: true })` or the CLI, then authenticate with a configured dashboard account. The explorer requests bounded pages; it does not connect directly to LevelDB from the browser.

## Example {#example}

```js
const db = await connect({
  storagePath: "./data",
  startDashboard: true,
  dashboardPort: 8971,
});
console.log("Dashboard at http://localhost:8971");
```

## Limitations and trade-offs {#limitations}

The dashboard is not an observability platform or backup console. Metrics are process-wide counters; there is no audit log, login throttling, cluster control, backup/restore UI, or dedicated editor for each advanced structure. Create the admin account with the CLI or the one-time setup link before first use.

## Frequently asked questions {#faq}

### Does the dashboard expose every data method? {#faq-1}

The Data Operations catalog presents supported allowlisted methods; availability depends on the selected transport.

### Are dashboard metrics per namespace? {#faq-2}

No. Current counters are process-wide.

## Related documentation {#related}

- [SSDiskDB CLI Reference](/cli/)
- [SSDiskDB Security](/security/)
- [SSDiskDB Features](/features/)
- [SSDiskDB Monitoring](/monitoring/)
