---
title: "Run SSDiskDB in the Background as a Service"
description: "Keep SSDiskDB running after you close the terminal and after reboots with ssdiskdb service: systemd on Linux, launchd on macOS, a sign-in entry on Windows."
keywords: ["SSDiskDB service","run SSDiskDB in the background","SSDiskDB systemd","SSDiskDB launchd","SSDiskDB Windows startup","ssdiskdb service install","start SSDiskDB at boot","SSDiskDB Redis password"]
slug: /guides/run-in-background/
sidebar_position: 3
---

`ssdiskdb start` runs the server only while its terminal is open. `ssdiskdb service install` runs the same server in the background instead: it starts now, starts again if it crashes, and starts again after a reboot or the next sign-in. The installers on [the install page](/guides/how-to-install-ssdiskdb/) run this command for you.

You need SSDiskDB installed as a global command (`npm install -g @manojgowdain/ssdiskdb`, or one of the installers). No administrator rights are needed on any system.

## Install the service {#install}

```bash
ssdiskdb service install
```

The output looks like this. It comes from a test run on Windows, with the paths, ports and secrets changed to the defaults:

```text
SSDiskDB is running in the background (Windows sign-in entry).
  Dashboard  http://localhost:8971
  Redis      redis://default:…@localhost:6379
  Data       C:\Users\you\.ssdiskdb\data
  Log        C:\Users\you\.ssdiskdb\logs\ssdiskdb.log

Create your admin account (this link works once):
  http://localhost:8971/setup?token=…

Note: It starts when you sign in to Windows.

Manage it with: ssdiskdb service status | stop | start | restart | logs | uninstall
```

What happened:

1. The server started in the background with the dashboard on port 8971 and gRPC on port 8972, listening on `127.0.0.1` (this computer only).
2. A **Redis port** was opened on 6379, or on 6380 if 6379 is already taken, with a **generated password**. Any Redis library can connect to the address on the `Redis` line. See [Connect Redis libraries](#redis).
3. The data lives in `~/.ssdiskdb/data` (see [Where things are](#files)).
4. Because the database has no admin account yet, the command printed a **one-time setup link**. Open it in a browser to create the admin account. If you already have an account, it prints `Sign in as <name>.` instead.

If the server does not answer within 30 seconds, the command stops and prints the last lines of the log.

## How it runs on each system {#systems}

The operating system is detected for you.

| System | What `service install` sets up | When it starts | After a crash |
| --- | --- | --- | --- |
| Linux with systemd | A systemd unit. As a normal user: a user unit in `~/.config/systemd/user/ssdiskdb.service`. As root: a system unit in `/etc/systemd/system/ssdiskdb.service`. | At boot (system unit), or when the user logs in (user unit; see the note below) | systemd restarts it after 2 seconds |
| macOS | A launchd agent in `~/Library/LaunchAgents/org.js.ssdiskdb.ssdiskdb.plist`, or a daemon in `/Library/LaunchDaemons/` when run as root | At login (agent) or boot (daemon) | launchd restarts it |
| Windows | A hidden start-up entry: the value `SSDiskDB (ssdiskdb)` in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, which starts a small supervisor without a console window | When you sign in to Windows | The supervisor restarts it, waiting 1 second, then longer after each quick crash (up to 30 seconds) |
| Linux without systemd (containers, some WSL setups) | A detached supervised process | Not after a reboot: run `ssdiskdb service start` from your start-up scripts | The supervisor restarts it |

**Linux user services and boot.** A systemd user service normally runs only while you are logged in. The installer tries `loginctl enable-linger` so that it starts at boot without a login. If that is not allowed, it prints a note; run the command it shows:

```bash
sudo loginctl enable-linger $USER
```

**Windows and sign-in.** The Windows entry starts at sign-in, not at boot. If the computer restarts and nobody signs in, the server is not running. For a Windows server that must run without anyone signed in, use a Windows service wrapper or Task Scheduler around `ssdiskdb start`, or run SSDiskDB in [Docker](/guides/how-to-run-ssdiskdb-with-docker/).

The Linux and macOS setups are written from the code of `ssdiskdb service`. The unit file and the plist are plain text: you can read them at the paths above.

## Manage the service {#commands}

| Command | What it does |
| --- | --- |
| `ssdiskdb service install [options]` | Installs and starts the service, or updates it (see [Change the settings](#change)). |
| `ssdiskdb service status` | Says whether it runs, its process ID, how long it has been up and its health, with the dashboard address, data folder and log file. Exits with code 0 when running and 3 when not. Add `--json` for a machine-readable answer. |
| `ssdiskdb service url` | Prints the Redis address with its password, such as `redis://default:<password>@localhost:6379`, ready for a Redis library. |
| `ssdiskdb service stop` | Stops the server cleanly. It starts again at the next boot or sign-in, or with `service start`. |
| `ssdiskdb service start` | Starts it again after a stop. |
| `ssdiskdb service restart` | Stops and starts it, for example after changing an environment file. |
| `ssdiskdb service logs` | Shows the last 50 lines of the log. `--lines 200` shows more, `--follow` keeps printing new lines until you press Ctrl+C. |
| `ssdiskdb service uninstall` | Stops the server and removes the service. Your data is kept. |

Example output of `status`:

```text
ssdiskdb is running (pid 14764, up 4 s, health ok).
  Managed by Windows sign-in entry
  Dashboard  http://localhost:8971
  Data       C:\Users\you\.ssdiskdb\data
  Log        C:\Users\you\.ssdiskdb\logs\ssdiskdb.log
```

When the service is stopped, the first line reads `ssdiskdb is installed but not running. Start it with: ssdiskdb service start`.

## Options {#options}

`service install` accepts most options of `ssdiskdb start` and passes them on to it:

| Option | Default | Meaning |
| --- | --- | --- |
| `--port <port>` | `8971` | Dashboard and HTTP API port |
| `--grpc-port <port>` | `8972` | gRPC port |
| `--host <address>` | `127.0.0.1` | Address the dashboard and gRPC listen on. `127.0.0.1` accepts this computer only; `0.0.0.0` accepts other machines, so use it behind a firewall or with TLS. |
| `--path <folder>` | `~/.ssdiskdb/data` | Database folder |
| `--resp-port <port>` | `6379`, or `6380` if 6379 is taken | Port for Redis libraries |
| `--resp-host <address>` | `127.0.0.1` | Address of the Redis port. Any other address also needs a password and TLS (`--resp-key`, `--resp-cert`). |
| `--no-redis` | | Do not open a Redis port |
| `--env-file <file>` | | A `KEY=value` file with secrets and settings for the server (see below) |
| `--name <name>` | `ssdiskdb` | Name of the service, to run [several side by side](#several) |
| `--cache <n>`, `--cache-policy lru\|lfu`, `--cache-max-bytes <n>` | off | In-memory cache |
| `--durability async\|sync` | `async` | `sync` waits for the disk on every write |
| `--read-only` | | Refuse all writes |
| `--tls-key <file>`, `--tls-cert <file>` | | HTTPS for the dashboard and TLS for gRPC ([TLS](/security/tls/)) |
| `--resp-key`, `--resp-cert`, `--resp-ca` | | TLS for the Redis port |
| `--backup-dir <dir>`, `--backup-interval <minutes>`, `--backup-keep <n>` | | A fixed backup schedule. You can also leave these out and set the schedule in the dashboard or with `ssdiskdb backups schedule` ([backups](/guides/backup-to-s3/#schedule)). |

Relative file and folder paths are turned into absolute paths when you install, so the service finds them later. `--port`, `--grpc-port` and the Redis port are checked first: if one is in use, `install` stops with a message such as `Port 8971 is already in use. Choose another with --port <port>.`

**Passwords never go on the command line**, where other users of the computer could see them. `service install --resp-password …` is refused. Put secrets in a file instead and pass `--env-file`:

```bash
# ~/ssdiskdb.env, readable only by the user that runs the service
SSDISKDB_RESP_PASSWORD=choose-a-long-password
SSDISKDB_BACKUP_PASSPHRASE=another-long-passphrase
SSDISKDB_METRICS_TOKEN=a-token-for-prometheus
```

```bash
chmod 600 ~/ssdiskdb.env
ssdiskdb service install --env-file ~/ssdiskdb.env --resp-port 6379
```

When you use `--env-file`, no password is generated, and the Redis port is opened only if you also pass `--resp-port`. Any variable that `ssdiskdb start` reads can go in the file, for example `SSDISKDB_BACKUP_PASSPHRASE` to encrypt scheduled backups.

## Connect Redis libraries {#redis}

Without `--no-redis` and without `--env-file`, the service opens a Redis port with a password that was generated for you. Print the full address at any time:

```bash
ssdiskdb service url
```

Then give that address to your library, for example in Node.js:

```js
import { createClient } from "redis";

// Put the address from `ssdiskdb service url` in your app's settings, not in the code.
const redis = createClient({ url: process.env.REDIS_URL });
await redis.connect();
```

That password opens the server's own keys (the "Local" namespace). A Redis library can also sign in with a server ID as the username and its API key as the password; it then sees only that server's namespace, like the other clients. See [Redis protocol](/resp/) and [Allowed servers](/dashboard/#servers).

The password is kept when you run `service install` again, so connected applications keep working. It is deleted by `service uninstall`.

## Where things are {#files}

Service files live in one folder, `SSDISKDB_HOME`. By default it is `.ssdiskdb` in your home folder:

| System | Default `SSDISKDB_HOME` |
| --- | --- |
| Linux | `/home/<you>/.ssdiskdb` (`/root/.ssdiskdb` when installed as root) |
| macOS | `/Users/<you>/.ssdiskdb` |
| Windows | `C:\Users\<you>\.ssdiskdb` |

Inside it:

| Path | What it is |
| --- | --- |
| `data/` | The database: keys, accounts, allowed servers and settings. Services with another `--name` use `data-<name>/`. `--path` puts it elsewhere. |
| `data/backups/` | Backups taken from the dashboard or with `ssdiskdb backups` ([Backup and restore](/features/backup-restore/)) |
| `logs/<name>.log` | Everything the server prints. When it passes 10 MB it is renamed to `<name>.log.1` and a new one starts. |
| `services/<name>.json` | The service's settings: the options it starts with, the Node.js program and the SSDiskDB command it uses |
| `services/<name>.env` | The generated Redis password (only readable by you on Linux and macOS) |
| `services/<name>.vbs`, `.pid`, `.stop` | Windows only: the hidden launcher and the supervisor's bookkeeping |

To keep everything in another place, set `SSDISKDB_HOME` before you install and keep it set when you run other `service` commands:

```bash
export SSDISKDB_HOME=/srv/ssdiskdb
ssdiskdb service install
```

The log can hold the one-time setup link, so on Linux and macOS it is created readable only by you.

With a service installed, CLI commands such as `ssdiskdb usage` or `ssdiskdb backups` use the service's data folder when you leave out `--path` and the current folder has no `./ssdb-local-db`. This works for the service named `ssdiskdb`; for other names, pass `--path`.

## Change the settings {#change}

Run `service install` again. Two rules:

- **Without options**, it keeps the options it had and simply restarts the server, for example after an upgrade.
- **With options**, the new options **replace** the earlier ones. Options you leave out go back to their defaults, except the data folder (kept unless you pass `--path`) and the generated Redis password. So pass every option you want each time:

```bash
ssdiskdb service install --port 9000 --cache 100000 --resp-port 6380
ssdiskdb service status --json    # "startArgs" lists the options in use
```

## Run several services {#several}

`--name` gives each service its own name, data folder, log and Redis password. Give each one its own ports:

```bash
ssdiskdb service install --name staging --port 9100 --grpc-port 9101 --resp-port 6390
ssdiskdb service status --name staging
ssdiskdb service logs --name staging
ssdiskdb service uninstall --name staging
```

Every `service` command takes `--name`; without it, it works on the service called `ssdiskdb`. Names use letters, digits, dashes and underscores.

## Upgrade {#upgrade}

Run the installer again ([install page](/guides/how-to-install-ssdiskdb/)). It stops the running service, installs the new version, and runs `ssdiskdb service install`, which keeps your options. Your data and settings stay.

To do it by hand:

```bash
ssdiskdb service stop
npm install -g @manojgowdain/ssdiskdb@latest
ssdiskdb service install
```

Stop the service first: on Windows, npm cannot replace files that the running server has open.

The service remembers the exact Node.js program and SSDiskDB files it was installed with. If you upgrade or move Node.js, run `ssdiskdb service install` again so the service uses the new one. Do not install the service from `npx`: npx keeps the package in a cache that can be cleared, and `install` warns you if you do.

## Uninstall {#uninstall}

```bash
ssdiskdb service uninstall
```

This stops the server, removes the systemd unit, launchd file or Windows start-up entry, and deletes the service's settings and generated Redis password. It prints where your data is: the database folder, its backups and the logs are **kept**. Delete `~/.ssdiskdb` yourself if you want them gone, and `npm uninstall -g @manojgowdain/ssdiskdb` removes the command.

## Troubleshooting {#troubleshooting}

| Message or problem | What to do |
| --- | --- |
| `Port 8971 is already in use` | Another program, or `ssdiskdb start` in a terminal, uses the port. Stop it, or pick another port with `--port`. |
| `Another 'ssdiskdb start' already has … open` | A server in a terminal holds the same data folder. Stop it with Ctrl+C, then install again. |
| `The server did not start within 30 seconds` | The last log lines are printed with the message. `ssdiskdb service logs --lines 100` shows more. |
| `No service named … is installed` | Check the `--name`, and that `SSDISKDB_HOME` is the same as when you installed. |
| The server is gone after a reboot on Linux | Enable lingering for your user (see [How it runs](#systems)), or install as root. |
| The server is not running after a Windows restart | It starts when you sign in. Sign in, or run `ssdiskdb service start`. |

## Frequently asked questions {#faq}

### Can other machines connect? {#faq-network}

Not by default: the service listens on `127.0.0.1`. Install it with `--host 0.0.0.0` (and TLS, see [TLS](/security/tls/)) to accept other machines, and open the port in your firewall. The Redis port has its own `--resp-host`, which needs a password and TLS for any address other than `127.0.0.1`.

### Where is the setup link if I missed it? {#faq-setup-link}

`ssdiskdb service logs` shows it while no admin account exists. Or create the account in a terminal: `ssdiskdb credentials --username <name> --password <password>`.

### Does `service stop` disable the service? {#faq-stop}

No. It stops the server now; it starts again at the next boot or sign-in. To remove it for good, use `service uninstall`.

## Related documentation {#related}

- [How to install SSDiskDB](/guides/how-to-install-ssdiskdb/)
- [Dashboard guide](/dashboard/)
- [CLI reference](/cli/)
- [Back up to S3, R2 or B2](/guides/backup-to-s3/)
- [Redis protocol](/resp/)
- [TLS](/security/tls/)
