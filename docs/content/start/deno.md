---
title: "SSDiskDB for Deno from JSR"
description: "Use SSDiskDB from Deno: add the JSR package, run a program with the permissions it needs, and solve the common problems with gRPC and npm folders."
keywords: ["SSDiskDB Deno", "SSDiskDB JSR", "Deno key-value database", "Deno persistent cache"]
slug: /deno/
sidebar_label: "Deno"
sidebar_position: 5
---

```bash
deno add jsr:@manojgowdain/ssdiskdb
```

You need Deno 2 and a [running server](/install/#server).

## First program {#first}

```ts title="main.ts"
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect(Deno.env.get("SSDISKDB_URL")!);

await db.set("user:1", { name: "Asha" }, { ttl: 30 * 60_000 });
console.log((await db.get("user:1")).name); // Asha
await db.close();
```

```bash
export SSDISKDB_URL='ssdiskdb://<api-key>@localhost:8972/my-app'
deno run --allow-net --allow-env main.ts
```

`--allow-net` lets it reach the server. `--allow-env` is for your address and the gRPC library's settings.

## If it does not work {#problems}

| Problem | Solution |
| --- | --- |
| `http2.getDefaultSettings` is missing (Deno 2.4) | Use a newer Deno, or HTTP: port 8971 and `connect(url, { type: "http" })` |
| "Could not find a matching package" in a folder with a `package.json` | Put `{ "nodeModulesDir": "none" }` in `deno.json`, or run with `--node-modules-dir=none` |
| A version published today is refused | Deno waits 24 hours for new packages; pass `--min-dep-age=0` to skip that |
