---
title: "SSDiskDB Dashboard: Keys, Storage and Backups"
description: "A tour of the SSDiskDB dashboard: first sign-in, live Overview, keys and expiry, operations, Pub/Sub, storage, backups, accounts, connection code and settings."
keywords: ["SSDiskDB dashboard","SSDiskDB web UI","manage keys in the browser","set key expiry in the dashboard","SSDiskDB backups dashboard","SSDiskDB storage usage","dashboard roles admin senior junior","open the SSDiskDB dashboard"]
slug: /dashboard/
sidebar_position: 2
---

The dashboard is the web page that comes with every SSDiskDB server. You can use it to look at your data, change it, see how much space it takes, take and restore backups, and decide who may sign in. It needs nothing extra: the server serves the page itself.

![The SSDiskDB dashboard Overview page, with live figures for keys, operations per second, reads, writes and cache hit rate, a throughput chart and the storage used](/images/dashboard/overview.webp)

## Open the dashboard {#open}

The dashboard runs wherever the server runs. Pick the way you start SSDiskDB:

- **As a background service** (what the installers set up): open `http://localhost:8971`. `ssdiskdb service status` prints the address. See [Run SSDiskDB in the background](/guides/run-in-background/).
- **In a terminal**: run `ssdiskdb start --path ./data`, then open `http://localhost:8971`. Use `--port` to pick another port.
- **From your own Node.js code**:

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({
  storagePath: "./data",
  startDashboard: true,
  dashboardPort: 8971,
});
```

The dashboard talks to the server over HTTP; the browser never opens the database files. To reach it from another machine, start the server with `--host 0.0.0.0`, and protect it with HTTPS (`--tls-key` and `--tls-cert`, see [TLS](/security/tls/)) or keep it on a private network.

## First run: create the admin account {#first-run}

A new database has no accounts, so the first page you see is **Create the admin account**. There are two ways to fill it in:

1. **With the setup link.** When there is no admin account, the server prints a one-time link such as `http://localhost:8971/setup?token=…`. `ssdiskdb start` prints it in the terminal, and `ssdiskdb service install` prints it after it starts the service (it is also in the service log). Open the link, choose a username and a password of at least 8 characters, and type the password twice. The token fills itself in, and the page removes it from the address bar.
2. **From a terminal**, before or while the server runs:

```bash
ssdiskdb credentials --username admin --password 'a-long-secret'
```

After that, the dashboard shows the **Sign in** page. It has two tabs:

- **Account**: the username and password of the admin or of a team account (see [Accounts](#accounts)).
- **Connection URI**: paste an `ssdiskdb://<api-key>@host:8971/<server-id>` address to browse another server's data as one of its allowed servers. You only see that server's namespace, and the pages that manage a server (Storage, Backups, Allowed servers, Accounts) are hidden.

A session lasts 24 hours or until you choose **Sign out** at the bottom of the menu. Repeated wrong passwords are slowed down.

## Find your way around {#layout}

The menu on the left has three groups:

| Group | Pages |
| --- | --- |
| Data | [Overview](#overview), [Keys](#keys), [Operations](#operations), [Pub/Sub](#pubsub) |
| Server | [Storage](#storage), [Backups](#backups), [Allowed servers](#servers), [Accounts](#accounts) |
| You | [Connect](#connect), [Settings](#settings), and a link to this documentation |

Below the menu you see who is signed in and their role (admin, senior or junior). Some pages and buttons only appear for roles that may use them; the [roles table](#roles) lists them. Every page has its own address, such as `http://localhost:8971/#/keys`, so you can bookmark it.

## Overview {#overview}

The Overview shows what the database is doing right now. It refreshes every 2 seconds by default ("Live · updates every 2 s"). **Pause** freezes it, for example to read a number, and **Resume** starts it again.

It is made of widgets:

| Widget | What it shows |
| --- | --- |
| Summary | Number of keys and namespaces, operations per second with a small trend line, total reads and writes with their current rate, and the cache hit rate ("Off" when the cache is not enabled). |
| Throughput | A chart of reads, writes and deletes per second over the last 2 minutes (you can change the window in [Settings](#settings)). **Show table** lists every value, which also helps screen-reader users. |
| Storage used | Size on disk, how full the disk is ("Plenty of room", "Getting full" from 80 %, "Almost full" from 90 %), and the size of keys and values before compression. **See what uses it** opens the Storage page. |
| Keys by type | How many strings, hashes, lists and so on there are. A hash or sorted set counts as one key. **Recount** counts again. |
| Expiring soon | Records grouped by time left: within an hour, 1 to 24 hours, 1 to 7 days, later, never. |
| Keys by namespace | Keys per namespace. "Local" is the server's own data; each allowed server has its own namespace. |
| Cache | Entries and memory of the in-memory cache, with hits and misses, or a note that the cache is off. |
| Activity since start | Bytes read and written, deletes, expired keys, expiry sweeps, keys removed by sweeps and open connections. |
| Connect an app | Ready-to-paste code for Node.js and for Redis libraries. |

Key counts are refreshed every 30 seconds. On a very large database the count stops at 50,000 records and the figures are shown as minimums (for example "50K+").

The chart collects data only while the Overview is open in your browser. It keeps its history when you switch to another page and back, and starts again when you reload the page.

### Change the layout {#edit-layout}

You can arrange the Overview the way you like. Choose **Edit layout**:

![The Overview in Edit layout mode: each widget has up and down arrows, a Half width or Full width button and a Hide button, with Reset layout and Done at the top](/images/dashboard/overview-edit.webp)

- **Move** a widget by dragging it onto another one, or with its up and down arrow buttons.
- **Resize** it with **Half width** or **Full width**. Two half-width widgets sit side by side.
- **Hide** a widget with **Hide**. Hidden widgets get a **Show …** button in the edit bar, so you can bring them back.
- **Reset layout** puts every widget back where it started.
- **Done** leaves edit mode.

Changes are saved as you make them, in this browser and for your account only. Someone else signing in on the same computer gets their own layout, and you get the default layout on another browser.

## Keys {#keys}

The Keys page lists what is stored, page by page.

![The Keys page: a search box, a type filter, a namespace filter, Search, Reload, Add key and Flush buttons, and a table with type, namespace, key, value preview and Expires columns](/images/dashboard/keys.webp)

### Find keys {#keys-search}

- **Search keys** matches any part of a key name, in upper or lower case. Type `user:` to find `user:1`, `user:2` and `olduser:7`.
- **All types** narrows the list to one type: string, hash, sorted set, list, set, exact-set, geospatial, stream or JSON.
- **Namespace (server ID)** shows only the keys of one allowed server. Leave it empty for every namespace.

Press **Search** to apply the filters, **Clear filters** to remove them, and **Reload** to read the page again. The number of rows per page is at the bottom of the table (25, 50, 100 or 200); the default comes from [Settings](#settings).

Each row shows the type, the namespace, the key, a short preview of the value and when it expires. A hash shows one row per field and a sorted set one row per member, written as `profile:1 › city`.

Every row has these buttons:

- **View** opens the key: its type, namespace, expiry, the name it is stored under, and the whole value. From there you can **Copy key**, **Copy value**, **Change expiry** and, for strings, JSON documents and hash fields, **Edit value**.
- The copy button copies the key name, ready to use in code.
- **Delete** removes the key. For a hash field or a sorted-set member, only that field or member is deleted; the rest of the hash stays.

### Add a key {#keys-add}

Choose **Add key**, then pick a type:

| Type | What you fill in |
| --- | --- |
| string | A key and a value. Saving replaces any value already there. |
| hash field | The hash name, a field and a value, such as `profile:1`, `email`, `asha@example.com`. |
| list | A key and items, one per line. New items go at the end of the list. |
| set | A key and items, one per line. Items already in the set are skipped. |
| sorted-set member | The sorted set name, a member and a score (a number). |
| JSON document | A key and a JSON document. Saving replaces the whole document. |

Values are read as JSON when they are valid JSON, otherwise as text: `42` is stored as a number, `"42"` as text, and `hello` as text.

Each type also asks when it expires: never, 5 minutes, 1 hour, 1 day, 7 days, 30 days, a custom length, or an exact date and time. For a **hash field** or a **sorted-set member**, this expiry belongs to that one field or member only. For a list or set that already exists, an expiry you choose applies to the whole list or set, and "Never expire" leaves its current expiry as it is.

Geospatial data, streams and exact-sets are added on the [Operations](#operations) page.

### Edit a value {#keys-edit}

Open a key with **View** and choose **Edit value**. For a string or hash field, pick how to store it: **Text, exactly as typed**, or **JSON** (objects, lists, numbers, true, false). The editor also asks about the expiry, with **Keep the current expiry** selected when the key has one. Values that contain binary data cannot be edited as text; change them on the Operations page.

### See and change when a key expires {#expiry}

The **Expires** column counts down the time left, such as "in 4 min", and shows "never" for keys that do not expire. Hover over it to see the exact date and time. A key with less than a minute left is highlighted.

To change it, click the value in the Expires column (or **Change expiry** in the View window):

![The expiry dialog for the hash profile:1, saying that the expiry applies to the whole hash, with the choices Never expire, 5 minutes, 1 hour, 1 day, 7 days, 30 days, Custom length and Exact date and time](/images/dashboard/expiry.webp)

1. The dialog says when the key expires now.
2. Pick one of the choices:
   - **Never expire** removes the expiry.
   - **5 minutes**, **1 hour**, **1 day**, **7 days** or **30 days** start counting from now.
   - **Custom length** takes a number and a unit: seconds, minutes, hours or days.
   - **Exact date and time** takes a date and time in your own time zone.
3. Choose **Save expiry**.

When the row is a hash field or a sorted-set member, the dialog explains that the expiry applies to the **whole hash or sorted set**: every field gets the same expiry, not only the one you clicked. (To give one field its own expiry, add or edit that field with an expiry, as described in [Add a key](#keys-add).)

When a key expires it is deleted for good. Junior accounts see the countdown but cannot change it.

### Work on several keys at once {#keys-bulk}

Tick the boxes at the start of the rows (the box in the header selects every row on the page). A bar appears with:

- **Set expiry**: the same expiry dialog, applied to every selected key. Several fields of one hash count as one key, and the expiry covers the whole hash, including fields you did not select.
- **Delete selected**: deletes the selected rows. For hashes and sorted sets only the selected fields and members are deleted.
- **Clear selection**.

If some keys fail, the page says which ones and why, and leaves only those selected so you can try again.

### Flush {#keys-flush}

**Flush…** (admin only) deletes every key in the database, or in the namespace you are connected to with a Connection URI. Accounts and allowed servers are kept. You have to type `flush` to confirm. This cannot be undone, so take a [backup](#backups) first.

## Operations {#operations}

The Operations page runs one command and shows its reply. It lists every data operation SSDiskDB has, grouped by category (strings and keys, hashes, lists, sets, sorted sets and so on). A dot marks operations that change data.

![The Operations page with a filter box and a list of operations such as get, set, expire, ttl and persist, where a dot marks the ones that change data](/images/dashboard/operations.webp)

1. Type part of a name in **Filter**, or scroll the list, and choose an operation.
2. The **Arguments** box is filled with an example. Arguments are a JSON array in the order the method takes them, for example `["profile:1", "city", "Mysuru"]` for `hset`.
3. Choose **Run**. The reply appears below.

Operations that remove data, such as `del`, are labelled "needs confirmation" and ask before they run. Operations labelled "admin" (`flush`, `flushall`) only run for the admin. Junior accounts can only run read operations. Every operation is described in the [API reference](/api/).

## Pub/Sub {#pubsub}

The Pub/Sub page shows messages as they are published on this server, and lets you publish one.

- **Pattern** chooses which channels to watch: `*` for all, `orders:*` for every channel that starts with `orders:`. Choose **Watch** to apply it, **Pause** to stop the list from moving, and **Clear** to empty it.
- **Channels** lists the channels that have at least one subscriber right now.
- **Publish** (admin and senior) sends a message to a channel and says how many listeners received it. The dashboard's own watcher counts as one.

Messages published with the Publish form, with `PUBLISH` over the Redis port, or by application code inside the server process appear here. Pub/Sub works inside the server process only, so the page is not available over a Connection URI. See [Publish and subscribe](/features/publish-subscribe/).

## Storage {#storage}

The Storage page answers "how much space does this take, and what uses it?". Everyone except remote (Connection URI) sessions can open it; the Maintenance section is for the admin.

![The Storage page with Space on this disk, Files on disk by kind, Size by type, Size by namespace and a table of the largest keys](/images/dashboard/storage.webp)

| Section | What it tells you |
| --- | --- |
| Space on this disk | How much SSDiskDB uses on disk, how full the whole disk is and how much is free. Also the size of keys and values before compression, plus their indexes. |
| Files on disk | The size on disk of the data files (your keys and values, sorted and compressed), the write log (the newest writes), settings (accounts, allowed servers and schedules) and other files. |
| Size by type | How much each type takes, uncompressed. |
| Size by namespace | How much each namespace takes. |
| Largest keys | The biggest keys, with their type, namespace, number of records and size. Click a key to open it on the Keys page. |
| Time to expiry | Records that expire within an hour, in 1 to 24 hours, in 1 to 7 days, later, or never. Each hash field and sorted-set member counts as one record, because each can have its own expiry. |
| Health checks | Storage (a test read and how long it took), free space, expiry cleanup and whether writes are allowed. |
| Cache | Entries, memory, keys pushed out to make room and the policy (LRU or LFU), when the cache is on. |
| Storage engine | How long the server has been running, the engine's memory, files per level and whether writes wait for the disk (`--durability sync`). |

The size on disk and the uncompressed size differ: files are compressed, and deleted or replaced data stays in the files until the next compaction. On a large database the page stops counting after a limit and says that sizes are minimums; the file sizes are always exact. **Count again** recounts. The admin also sees the database folder at the top of the page.

The same report is available in a terminal with `ssdiskdb usage`; see [How much space is used](/monitoring/#space).

### Maintenance (admin) {#maintenance}

| Task | What it does |
| --- | --- |
| Compact | Rewrites the data files without deleted and replaced data, to give space back to the disk. Reads and writes keep working, but may be slower. It asks first, because it uses the disk heavily for a while. |
| Run check | Reads every record and its indexes and changes nothing. It reports damaged records, missing or out-of-date expiry and sorted-set index rows, and keys of an unknown kind. If index rows need fixing, a **Repair indexes** button appears; it rebuilds the indexes without changing your data. Damaged records cannot be repaired: restore them from a backup. |
| Make read-only / Allow writes | Refuses every write from every application until you turn it off or restart the server. Useful while you move or inspect data. |
| Empty cache | Forgets what the in-memory cache holds (shown only when the cache is on). No stored data is lost. |

## Backups {#backups}

The Backups page (admin only) takes backups, restores them, keeps them on a schedule and copies them to your own S3-compatible bucket.

![The Backups page: Back up now, Add from a file and Reload buttons, a list of backups with their size and copies on this server and in the bucket, a Schedule panel and a Your bucket panel](/images/dashboard/backups.webp)

- **Back up now** saves everything as it is at this moment; applications keep reading and writing meanwhile. You can encrypt the backup with a passphrase (8 characters or more; SSDiskDB does not keep it, so write it down) and, when a bucket is connected, also copy it to the bucket.
- **Your backups** lists every backup on this server and in your bucket, with its date, where it came from (taken by hand, scheduled, safety copy before a restore, or added from a file), the number of records, whether it is encrypted, and its size. **Download** saves a copy on your computer, **Delete** removes one copy, **Copy to bucket** and **Copy to server** copy it between the two places.
- **Add from a file…** uploads a `.ssdbak` file from your computer. The server checks that the file is complete before it lists it.
- **Restore…** brings a backup back. You choose **Replace it** (delete every key, then load the backup; you have to type `replace`) or **Merge into it** (keys from the backup overwrite keys with the same name, all other keys stay). A safety copy of your current data is taken first, named `before-restore-…`.

![The Restore a backup dialog with the choices Replace it and Merge into it, a note that a safety copy is taken first, and a box to type replace to confirm](/images/dashboard/restore.webp)

- **Schedule** takes backups automatically (every hour, 6 hours, 12 hours, day, week, or any number of minutes from 5), keeps the number you choose, and can copy each one to the bucket. Only scheduled backups are deleted by the schedule.
- **Your bucket** connects AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces, Wasabi, MinIO or another S3-compatible service. The connection is tested before it is saved.

The step-by-step guide is [Back up to S3, R2 or B2](/guides/backup-to-s3/), and the details of the backup files are in [Backup and restore](/features/backup-restore/).

## Allowed servers {#servers}

Applications that connect over the network (HTTP, gRPC, the Node.js, Python and Go clients, and Redis libraries that sign in with a server ID) need a **server ID** and an **API key**. Each server ID has its own namespace: it sees only its own keys, stored under `client:<server-id>:`.

To allow an application:

1. Type a name for it in **Server ID or IP address**, such as `web-1`. Use letters, digits, dots, dashes or underscores.
2. Leave **API key** empty to have one generated, or type your own of at least 8 characters.
3. Choose **Allow server**.

The table shows each server's status (Online when it sent a heartbeat in the last 30 seconds, Offline, or Blocked), its API key and its last heartbeat. The buttons:

- **Show** / **Hide** (admin) reveals the API key.
- **Copy URI** (admin) copies a ready-made `ssdiskdb://` connection address with the key in it.
- **Block** / **Unblock** stops or allows the key without deleting anything.
- **New key** (admin) issues a new API key; the old one stops working at once.
- **Remove** deletes the entry. Its key stops working immediately; its data stays in the database.

Senior accounts can add, block and remove servers but see API keys as dots. The same list is managed in a terminal with `ssdiskdb server add|remove|list` ([CLI](/cli/#accounts)).

## Accounts {#accounts}

The Accounts page (admin only) creates sign-ins for the people on your team. Fill in a username, a password (8 characters or more), the role, and your own admin password, then choose **Create account**. Removing an account also asks for your admin password. In a terminal, use `ssdiskdb subaccount create|remove|list`.

### Roles {#roles}

There is one admin account and any number of senior and junior accounts.

| What they can do | Admin | Senior | Junior |
| --- | --- | --- | --- |
| See the Overview, Keys, Storage figures and Pub/Sub messages | Yes | Yes | Yes |
| Run read operations | Yes | Yes | Yes |
| Add, edit and delete keys, change expiry, run write operations | Yes | Yes | No |
| Publish Pub/Sub messages | Yes | Yes | No |
| See the list of allowed servers | Yes | Yes (keys hidden) | Yes (keys hidden) |
| Add, block and remove allowed servers | Yes | Yes | No |
| See API keys, copy connection URIs, issue new keys | Yes | No | No |
| Flush the database, run `flush` and `flushall` | Yes | No | No |
| Storage maintenance (compact, check, read-only, empty cache) and the database folder path | Yes | No | No |
| Backups page | Yes | No | No |
| Accounts page | Yes | No | No |

These rules are enforced by the server, not only by hiding buttons. To change the admin's username or password, run `ssdiskdb credentials` again.

## Connect {#connect}

The Connect page has code to paste into your application, already filled in with this server's address. Replace `<api-key>` and `<server-id>` with the values from [Allowed servers](#servers).

![The Connect page with tabs for Node.js, Python, Go, HTTP, Redis libraries and Command line, and Node.js code that connects with an ssdiskdb:// address](/images/dashboard/connect.webp)

| Tab | What you get |
| --- | --- |
| Node.js | Connect to this server with an `ssdiskdb://` address, connect over gRPC, or open a database folder inside your own process with no server. See [Node.js SDK](/sdks/nodejs/). |
| Python | The `ssdiskdb` package, which talks to the server over HTTP. See [Python SDK](/sdks/python/). |
| Go | The Go client, which needs only the standard library. See [Go SDK](/sdks/go/). |
| HTTP | `curl` commands for the REST and RPC endpoints. See [REST API](/rest-api/). |
| Redis libraries | node-redis, ioredis, redis-py and go-redis, signing in with the server ID as username and the API key as password. See [Redis protocol](/resp/). |
| Command line | `ssdiskdb db call` against this server with `--remote`. See [CLI](/cli/). |

The Redis port is open when SSDiskDB runs as a [background service](/guides/run-in-background/); otherwise start the server with `--resp-port`. It listens on the server's own machine only unless you set `--resp-host`, which then also needs a password and TLS.

## Settings {#settings}

Settings change how the dashboard looks and refreshes for you. They are saved in this browser, for your account only, and take effect at once.

| Setting | Choices |
| --- | --- |
| Theme | Same as my computer (follows your system's light or dark mode), Light, Dark |
| Accent colour | Green, Blue, Plum, Clay |
| Density | Comfortable, or Compact to fit more rows on the screen |
| Refresh the Overview every | 2, 5, 10 or 30 seconds |
| Throughput chart shows the last | 1, 2, 5 or 15 minutes |
| Rows per page on Keys | 25, 50, 100 or 200 |

![The Overview in the dark theme](/images/dashboard/overview-dark.webp)

**Reset everything** puts appearance, refresh and the Overview layout back to the defaults; your data is not touched. If the browser does not let pages store anything (some private windows), the page says so and your choices last until you close it.

## Limitations {#limitations}

- Figures are for the whole server process; there is no history beyond what the open Overview has collected. For long-term graphs use Prometheus `GET /metrics` ([Monitoring](/monitoring/)).
- There is no audit log of who changed what.
- Over a Connection URI you see one namespace, and Storage, Backups, Allowed servers, Accounts and Pub/Sub are not available.
- Lists, sets, sorted sets, streams and geospatial data are changed with operations rather than edited in place.

## Frequently asked questions {#faq}

### I lost the setup link. What now? {#faq-setup-link}

Run `ssdiskdb credentials --username <name> --password <password>` on the server. For a background service, `ssdiskdb service logs` also shows the link if no account has been created yet.

### Why do I see a different layout on another computer? {#faq-layout}

Layout and settings are stored in the browser, not on the server. Each browser and each account has its own.

### Why does changing the expiry of one hash field change the others? {#faq-hash-expiry}

The expiry dialog sets the expiry of the whole hash. To give one field its own expiry, use **Add key** with the type "hash field", or edit the field, and choose an expiry there.

### Are dashboard figures per namespace? {#faq-namespace}

Key counts and sizes are shown per namespace (Keys by namespace, Size by namespace). Operation rates and latency are for the whole server.

## Related documentation {#related}

- [Run SSDiskDB in the background](/guides/run-in-background/)
- [Back up to S3, R2 or B2](/guides/backup-to-s3/)
- [Backup and restore](/features/backup-restore/)
- [TTL and key expiration](/features/ttl-expiration/)
- [CLI reference](/cli/)
- [Monitoring](/monitoring/)
- [Authentication](/security/authentication/)
- [API reference](/api/)
