---
title: "SSDiskDB 0.5 Command Line from npm"
description: "The ssdiskdb command of the 0.5 npm package: start the server, read and write keys, check and repair the database, make backups and copy data from Redis."
keywords: ["ssdiskdb CLI 0.5", "npx ssdiskdb", "ssdiskdb db call"]
slug: /legacy/cli/
sidebar_label: "Command line"
sidebar_position: 5
---

The `ssdiskdb` command comes with the 0.5 npm package. The 1.0 package has no command: there it [comes with the server](https://ssdiskdb.manojgowda.in/docs/cli/).

```bash
npm install @manojgowdain/ssdiskdb@0.5
npx ssdiskdb --help
```

Most commands take `--path <folder>`; without it they use `./ssdb-local-db`. They also work while the server is running on that folder.

## Server and accounts {#server}

| Command | What it does |
| --- | --- |
| `start` | Runs the [server](/legacy/server/) and the dashboard |
| `service install`, `status`, `logs`, `uninstall` | Runs it [in the background](/legacy/server/#service) |
| `server add <name>`, `list`, `remove <name>` | [Which applications may connect](/legacy/server/#allow) |
| `credentials --username <name> --password <password>` | Creates or changes the dashboard account |
| `subaccount create`, `list`, `remove` | Accounts for other people, with the role `junior` or `senior` |

## Read and write {#data}

```bash
npx ssdiskdb db call set '["greeting", "hello"]' --path ./data
npx ssdiskdb db call get '["greeting"]' --path ./data
npx ssdiskdb db methods          # every method you can call
npx ssdiskdb expire greeting 60000 --path ./data   # in milliseconds
npx ssdiskdb ttl greeting --path ./data
npx ssdiskdb scan greet --path ./data
```

The arguments are a JSON list, in the order of the [method](/api/). Methods that delete everything also need `--yes`.

## Look after the database {#maintenance}

| Command | What it does |
| --- | --- |
| `health` | Says if storage, disk space and expiry are fine |
| `info`, `usage` | Statistics, and what takes up space |
| `check`, `check --repair` | Checks every record; repairs the indexes |
| `compact` | Gives unused disk space back |
| `readonly on`, `readonly off` | Refuses writes on the running server |
| `repair` | The last resort for a database that does not open. Stop the server and copy the folder first |
| `backup`, `verify`, `restore`, `backups` | [Backups](/legacy/backup/) |
| `export <file.jsonl>`, `import <file.jsonl> --yes` | All data as readable JSON lines |

## Copy data from Redis {#redis}

```bash
npx ssdiskdb migrate commands --source redis://localhost:6379   # does SSDiskDB have what you use?
npx ssdiskdb migrate redis --source redis://localhost:6379 --path ./data --verify
```

It copies strings, hashes, lists, sets and sorted sets with their expiry. Add `--dry-run` to only look. The [Redis guide](https://ssdiskdb.manojgowda.in/docs/guides/migrate-from-redis/) has every step.
