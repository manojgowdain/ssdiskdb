---
title: "SSDiskDB 0.5 Dashboard for Node.js"
description: "Open the SSDiskDB 0.5 dashboard from the command line or from your Node.js program, create the first account, and give other people limited access."
keywords: ["SSDiskDB 0.5 dashboard", "startDashboard Node.js", "ssdiskdb credentials"]
slug: /legacy/dashboard/
sidebar_label: "Dashboard"
sidebar_position: 6
---

The dashboard shows your keys, statistics, applications and backups in the browser. In 0.5 it is part of the npm package.

```bash
npx ssdiskdb start --path ./data
```

It is at `http://localhost:8971`. You can also start it from your program:

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data", startDashboard: true, dashboardPort: 8971 });
```

## Create your account {#account}

There is no default password. Either open the link that `start` prints, which works once, or run:

```bash
npx ssdiskdb credentials --username admin --password "<your-password>" --path ./data
```

The password needs at least 8 characters. Run the same command again to change it.

## Accounts for other people {#roles}

```bash
npx ssdiskdb subaccount create --username asha --password "<their-password>" --role junior --path ./data
```

| Role | May |
| --- | --- |
| `junior` | look at data |
| `senior` | also change data, and allow or remove applications |
| admin (you) | do everything: see API keys, make backups, manage accounts, delete all data |

The command asks for your admin password, so create your own account first.

## Open it from another computer {#remote}

Do not open port 8971 to the internet without [TLS](/legacy/server/#tls). An SSH tunnel is simpler: run this on your computer, then open `http://localhost:8971`.

```bash
ssh -L 8971:127.0.0.1:8971 user@your-server
```

After 5 wrong passwords in 15 minutes, signing in is blocked for a while.
