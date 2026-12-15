---
title: "How to Install SSDiskDB: Installer, npm, Docker"
description: "Install SSDiskDB with one command on Linux, macOS or Windows, which also starts it in the background, or add it with npm, run it in Docker or use it from Deno."
keywords: ["install SSDiskDB","SSDiskDB installer","SSDiskDB npm install","install SSDiskDB on Windows","install SSDiskDB on Linux","install SSDiskDB on macOS","SSDiskDB Docker","SSDiskDB Deno JSR"]
slug: /guides/how-to-install-ssdiskdb/
sidebar_position: 1
---

There are two ways to use SSDiskDB, and the right install depends on which one you want:

- **As a server** with its dashboard, which your applications connect to over HTTP, gRPC or the Redis protocol. The [installers](#installer) set this up in one command, or use [Docker](#docker).
- **Inside your own Node.js application**, opening a database folder directly, with no server. Install the package with [npm](#npm).

## Install with one command {#installer}

The installers put the `ssdiskdb` command on your computer and start SSDiskDB in the background, so it keeps running after you close the window and comes back after a restart.

**Linux, macOS, or Git Bash on Windows:**

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | bash
```

**Windows PowerShell:**

```powershell
irm https://ssdiskdb.js.org/install.ps1 | iex
```

Both scripts are short, plain text and safe to read first: open [install.sh](pathname:///install.sh) or [install.ps1](pathname:///install.ps1) in your browser.

### What the installer does {#installer-steps}

1. **Checks Node.js.** SSDiskDB needs Node.js 20.19.0 or newer, with npm.
   - If Node.js is missing, it installs it: on Linux with your package manager (`apt-get` or `dnf`/`yum` with the NodeSource repository for Node.js 24, or `apk` or `pacman`), on macOS with Homebrew, and on Windows PowerShell with `winget` (Node.js LTS). On macOS without Homebrew and in Git Bash, it asks you to install Node.js from [nodejs.org](https://nodejs.org/) first.
   - If Node.js is installed but too old, it stops and asks you to upgrade it. It never replaces a Node.js you already have, because other programs may depend on it.
2. **Stops a running SSDiskDB service**, if there is one, so the upgrade can replace its files.
3. **Installs the package** with `npm install -g @manojgowdain/ssdiskdb`. On Linux and macOS it uses `sudo` when the global npm folder is not writable by you, and for installing Node.js; you may be asked for your password.
4. **Starts SSDiskDB in the background** with `ssdiskdb service install`: systemd on Linux, launchd on macOS, and a hidden start-up entry on Windows. See [Run SSDiskDB in the background](/guides/run-in-background/).

At the end you see something like this (shortened):

```text
SSDiskDB is running in the background (Windows sign-in entry).
  Dashboard  http://localhost:8971
  Redis      redis://default:…@localhost:6379
  Data       C:\Users\you\.ssdiskdb\data
  Log        C:\Users\you\.ssdiskdb\logs\ssdiskdb.log

Create your admin account (this link works once):
  http://localhost:8971/setup?token=…
```

### After the installer {#after-install}

1. Open the **setup link** it printed, and create the admin account. (Lost it? Run `ssdiskdb credentials --username <name> --password <password>`.)
2. Sign in to the dashboard at `http://localhost:8971`. The [dashboard guide](/dashboard/) walks through every page.
3. Connect an application: the dashboard's **Connect** page has ready-made code, and `ssdiskdb service url` prints the address for Redis libraries.

By default the server accepts connections from this computer only (`127.0.0.1`). To open it to other machines, see [Options](/guides/run-in-background/#options).

### Installer settings {#installer-settings}

The installers read three environment variables:

| Variable | Effect |
| --- | --- |
| `SSDISKDB_NO_SERVICE=1` | Only install the `ssdiskdb` command; start nothing. It then prints how to start it yourself. |
| `SSDISKDB_VERSION=0.5.0` | Install this version instead of the latest. |
| `SSDISKDB_SERVICE_ARGS="--port 9000"` | Options for `ssdiskdb service install`, separated by spaces, such as `--port 9000 --cache 100000` or `--no-redis`. |

With `bash`, set the variable for `bash`, not for `curl`:

```bash
curl -fsSL https://ssdiskdb.js.org/install.sh | SSDISKDB_SERVICE_ARGS="--port 9000" bash
curl -fsSL https://ssdiskdb.js.org/install.sh | SSDISKDB_NO_SERVICE=1 bash
```

In PowerShell, set it in the same window first:

```powershell
$env:SSDISKDB_VERSION = "0.5.0"
irm https://ssdiskdb.js.org/install.ps1 | iex
```

### Upgrade {#upgrade}

Run the same installer command again. It stops the service, installs the newest version (or `SSDISKDB_VERSION`), and starts the service again with the options it had. Your data, accounts and settings stay. Read [Upgrade to 0.5](/guides/upgrade-to-0-5/) before moving from 0.4.

If you pass `SSDISKDB_SERVICE_ARGS` during an upgrade, those options replace the service's earlier ones (see [Change the settings](/guides/run-in-background/#change)).

### Uninstall {#uninstall}

```bash
ssdiskdb service uninstall          # stops and removes the background service; data is kept
npm uninstall -g @manojgowdain/ssdiskdb
```

The data stays in `~/.ssdiskdb` until you delete that folder.

## Install with npm {#npm}

To use SSDiskDB inside your Node.js application, add the package to your project:

```bash
npm install @manojgowdain/ssdiskdb
```

```js
import { connect } from "@manojgowdain/ssdiskdb";

const db = await connect({ storagePath: "./data/ssdiskdb" });
try {
  await db.set("hello", { message: "world" });
  console.log(await db.get("hello"));
} finally {
  await db.close();
}
```

This opens a LevelDB folder inside your own process: there is no server to start, and the data stays in `./data/ssdiskdb` between runs. Only one process can open a folder at a time.

The package also contains the `ssdiskdb` command. Run it with `npx`, for example `npx ssdiskdb start --path ./data` to run the server and dashboard in the terminal. For a server that keeps running, install the command globally (`npm install -g @manojgowdain/ssdiskdb`) and use [`ssdiskdb service install`](/guides/run-in-background/); a service installed from `npx` can break when the npx cache is cleared.

With the class instead of `connect()`:

```js
import SSDiskDB from "@manojgowdain/ssdiskdb";

const db = new SSDiskDB("./data/ssdiskdb");
await db.open();          // throws now if the folder cannot be opened
await db.set("hello", "world");
await db.close();
```

## Run with Docker {#docker}

The repository includes a Docker Compose setup that builds the image locally and keeps the data on a bind mount:

```bash
git clone https://github.com/manojgowdain/ssdiskdb.git
cd ssdiskdb
docker compose up -d --build
```

On Linux and macOS, `curl -fsSL https://ssdiskdb.js.org/docker-install.sh | bash` does the same and installs Docker first if it is missing. See [Run SSDiskDB with Docker Compose](/guides/how-to-run-ssdiskdb-with-docker/) for the admin account, environment variables and upgrades.

## Use from Deno {#deno}

The package is also published on [JSR](https://jsr.io/@manojgowdain/ssdiskdb):

```bash
deno add jsr:@manojgowdain/ssdiskdb
```

## Verify the installation {#verify}

```bash
ssdiskdb --version          # or: npx ssdiskdb --version
```

prints `ssdiskdb <version>`. With the background service:

```bash
ssdiskdb service status
```

says whether it is running and where the dashboard is. The server's health check answers at `http://localhost:8971/health`.

## Limitations {#limitations}

- The installers need internet access to npm (and to install Node.js if it is missing).
- On Windows the background service starts when you sign in, not at boot.
- The database folder must be on a local disk that is writable by the user running SSDiskDB, and only one process can open it at a time.

## Frequently asked questions {#faq}

### Do I need administrator rights? {#faq-admin}

Not for SSDiskDB itself: the service runs as your user. Installing Node.js may need them (the Linux installer uses `sudo`, and Windows may ask while `winget` installs Node.js). On Linux and macOS, a global npm folder owned by root also needs `sudo`, which the installer uses for you.

### Where is data stored? {#faq-data}

With the installers, in `~/.ssdiskdb/data` (`C:\Users\<you>\.ssdiskdb\data` on Windows). In your own application, in the folder you pass as `storagePath`; without one, `./ssdb-local-db`.

### Which package managers can install it? {#faq-package-managers}

npm for Node.js, and JSR for Deno. The installers use npm for you.

## Related documentation {#related}

- [Run SSDiskDB in the background](/guides/run-in-background/)
- [Dashboard guide](/dashboard/)
- [SSDiskDB Node.js SDK](/sdks/nodejs/)
- [Run SSDiskDB with Docker Compose](/guides/how-to-run-ssdiskdb-with-docker/)
- [Upgrade to 0.5](/guides/upgrade-to-0-5/)
- [CLI reference](/cli/)
