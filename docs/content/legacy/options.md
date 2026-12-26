---
title: "SSDiskDB 0.5 Options: Storage, Cache, Expiry and Servers"
description: "Every option of SSDiskDB 0.5 for Node.js: the storage folder, durability, read-only mode, the in-memory cache, expiry, and the servers it can start."
keywords: ["SSDiskDB 0.5 options", "SSDiskDB cache option", "LevelDB durability Node.js"]
slug: /legacy/options/
sidebar_label: "Options"
sidebar_position: 2
---

For the old 0.5 package. The 1.0 client has [other options](/connect/).

`new SSDiskDB(path, options)` and `connect(path, options)` take the same options. `connect` waits until the database is open. With `new`, the first call waits, or `await db.open()`.

```js legacy
import SSDiskDB, { connect } from "@manojgowdain/ssdiskdb";

const one = new SSDiskDB("./one", { cache: { enabled: true } });
const two = await connect({ storagePath: "./two" });

await one.set("a", 1);
await two.set("a", 2);
console.log(await one.get("a"), await two.get("a"));

await one.close();
await two.close();
```

```text output
1 2
```

## All options {#all}

| Option | Default | What it does |
| --- | --- | --- |
| `storagePath` | `./ssdb-local-db` | The database folder |
| `storage` | | [Safety and LevelDB settings](#storage) |
| `cache` | off | [Keeps keys in memory](#cache) |
| `ttl` | | [How often expired keys are removed](#ttl) |
| `backup` | off | [Backups on a schedule](/legacy/backup/#schedule) |
| `limits` | `{ maxBitOffset: 2 ** 26 }` | The largest bit offset |
| `startDashboard`, `dashboardPort`, `dashboardTls` | `false`, `8971` | [The dashboard](/legacy/dashboard/) |
| `startGrpcServer`, `grpc` | `false` | [The gRPC server](/legacy/server/#code) |
| `startRespServer`, `resp` | `false` | [The port for Redis clients](/legacy/server/#redis) |
| `remoteUrl` or `grpcTarget`, `apiKey`, `serverId`, `grpcTls`, `requestTimeoutMs` | | [Connect to a 0.5 server](/legacy/server/#connect) |

`encryptionKey` was removed in 0.4 and throws an error. See [older versions](/legacy/older-versions/#encryption).

## Storage {#storage}

```js legacy
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data", { storage: { durability: "sync" } });
await db.set("order:1", { paid: true });
console.log((await db.health()).status);
await db.close();
```

```text output
ok
```

| `storage.` | Default | What it does |
| --- | --- | --- |
| `durability` | `"async"` | `"async"` survives a crash of your program. `"sync"` also survives a power cut, and writes are slower |
| `readOnly` | `false` | Refuses every write |
| `minFreeBytes` | 256 MiB | With less free disk space, `health()` says `degraded` |
| `cacheSize`, `writeBufferSize`, `blockSize`, `maxOpenFiles`, `maxFileSize`, `compression` | LevelDB's own | LevelDB settings. Change them only after measuring |

## Cache {#cache}

The cache holds copies of keys in memory. Your data is always on disk too.

| `cache.` | Default | What it does |
| --- | --- | --- |
| `enabled` | `false` | Turns it on. `maxEntries` alone does not |
| `maxEntries` | `10000` | How many keys to hold |
| `maxBytes` | no limit | About how much memory to use |
| `policy` | `"lru"` | `"lru"` drops the key not read for longest, `"lfu"` the one read least often |
| `admission` | `"always"` | `"second-hit"` holds a key only from its second read |
| `ttl` | | The longest time a copy is kept, in milliseconds |
| `negativeTtl` | `0` | How long to remember that a key does not exist |

`db.cacheStats()` shows how full it is, `db.cacheWarm("user:")` loads keys before they are needed, and `db.cacheInvalidate("user:")` drops them from memory.

## Expiry {#ttl}

You set expiry on each key, as in [1.0](/api/keys/). An expired key is never returned. A cleaner removes it from the disk later:

```js
const db = new SSDiskDB("./data", {
  ttl: { cleanupInterval: 1_000, cleanupBatchSize: 500 }, // the defaults
});
```
