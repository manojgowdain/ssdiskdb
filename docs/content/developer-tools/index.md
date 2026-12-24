---
title: "SSDiskDB Developer Tools: CLI, Dashboard, SDK"
description: "The tools that come with SSDiskDB: the ssdiskdb command-line interface, the web dashboard and the TypeScript package for Node.js, and when to use each one."
keywords: ["SSDiskDB developer tools","SSDiskDB CLI reference","SSDiskDB dashboard","Node.js database tooling","manage SSDiskDB from the CLI","inspect SSDiskDB data in a web dashboard"]
slug: /developer-tools/
---

In 1.0 (preview) both tools are Go programs, and the CLI also runs on your own computer: see [the new commands](/cli/#preview).

SSDiskDB provides a CLI for startup and selected management/data operations, plus an authenticated browser dashboard for paginated data inspection and administrative workflows.

## How it works {#how-it-works}

Choose the CLI for repeatable terminal commands and remote method calls, or the dashboard for interactive key browsing and role-aware operations. Both connect to the process that owns the LevelDB storage.

## Limitations and trade-offs {#limitations}

Neither tool is a full observability console, backup manager, cluster controller, or editor for every advanced structure. Secure credentials and listeners before exposing administrative surfaces.

## Frequently asked questions {#faq}

### Can the CLI manage clusters? {#faq-1}

No. SSDiskDB does not implement a cluster control plane.

### Does the dashboard connect directly from the browser to LevelDB? {#faq-2}

No. Browser requests go through the dashboard HTTP server.

## Related documentation {#related}

- [SSDiskDB CLI Reference](/cli/)
- [SSDiskDB Dashboard](/dashboard/)
- [SSDiskDB Node.js SDK](/sdks/nodejs/)
- [SSDiskDB Security](/security/)
