# Installing SSDiskDB and using it from your computer

**Status: agreed by the owner, 2026-12-24**, all four recommendations below. The steps are in
`project-phases/phases/phase-14-release.md`.

## The idea

There are two places, and each needs different things:

| | On the server (VPS) | On your computer |
|---|---|---|
| Runs | engine and dashboard | nothing |
| Needs | a small `ssdiskdb` command for service, update, backup and repair | the `ssdiskdb` CLI, or only the browser |
| Your application uses | the client library | the client library |

Daily work (looking at keys, allowing an app, taking a backup) should happen from your computer. Logging in to
the VPS should only be needed to install.

## Three ways to run it

All three run the same engine and dashboard on the same ports: dashboard 8970, HTTP 8971, gRPC 8972.

| Way | For | Command | Update |
|---|---|---|---|
| **1. Docker** (recommended for a VPS) | servers, trying it out | `docker compose up -d` with our `docker-compose.yml` | `docker compose pull && docker compose up -d` |
| **2. install.sh** | a VPS without Docker, small servers | `curl -fsSL https://ssdiskdb.js.org/install.sh \| sudo sh -s -- --service` | `sudo ssdiskdb self update` |
| **3. Clone** | working on SSDiskDB itself | `git clone …`, then `docker compose up --build`, or a build script with Rust, Go and Node | `git pull`, build again |

After any of them the steps are the same: open the setup link, create the admin account, allow an app, copy its
connection address into the application.

## The CLI

**Today** every CLI command needs the engine on the same machine: it reads `admin.token` from the data folder and
refuses any address that is not loopback. On a laptop it can do nothing for a VPS.

**Proposal: one program, two ways to install it.**

- *With the server* (`install.sh`, Docker image): it stays. The background service, updates, rollback, backups and
  repair are done by this command, so the server cannot do without it. You do not have to use it by hand.
- *On your computer*: `curl -fsSL https://ssdiskdb.js.org/install.sh | sh -s -- --cli` installs only the CLI: no
  engine, no dashboard, no service.

You save a server once, then every command goes there:

```sh
# Data commands, with the address the dashboard shows for an app. Limited to what that API key may do.
ssdiskdb context add shop ssdiskdb://<api-key>@db.example.com/shop
ssdiskdb get user:1

# Everything (apps, backups, accounts), through SSH
ssdiskdb context add prod --ssh deploy@203.0.113.10
ssdiskdb context add prod --ssh deploy@203.0.113.10 --docker ssdiskdb
ssdiskdb server add my-app
ssdiskdb backup create
```

**How `--ssh` works:** the CLI runs the same command on the server (`ssh deploy@… ssdiskdb server add my-app`, or
through `docker exec`). The admin token never leaves the server, no new port is opened, and the command always fits
the installed engine. Step 17.2 planned a tunnel to the admin port instead; that would copy the token to every
laptop and does not reach an engine inside a container.

## Using it well

| Situation | How the application connects |
|---|---|
| App and SSDiskDB on the same VPS | `127.0.0.1`, or the service name in the same Compose file. Fastest, nothing exposed. |
| App on another server | private network, or TLS on a domain name |
| Developing on your computer | SSDiskDB in local Docker, not the production server |
| Looking at the dashboard of a VPS | `ssh -L 8970:127.0.0.1:8970 deploy@…`, then http://localhost:8970; or a domain with HTTPS |

One API key per application, with only the permissions it needs. Client library: one connection, kept open and
shared (connecting is by far the slowest operation: about 100 per second against 1,500 reads).

**To change before the release:** ports 8971 and 8972 are open to every network by default and without TLS, so a
VPS with a public address sends API keys and data unencrypted. This is true of all three ways: the engine's own
default is `0.0.0.0`, and `docker/docker-compose.yml` publishes both ports on every address (Docker's published
ports also bypass the `ufw` firewall). Proposal: `127.0.0.1` by default, one setting to open it, and a TLS example.
Inside the container the engine keeps `0.0.0.0`; there the Compose file decides.

## Steps

| Step | Work |
|---|---|
| 14.2, 14.3 (changed) | `--cli` option in `install.sh` and `install.ps1`; 14.1 also builds a CLI-only archive |
| 14.5 (changed) | ports on `127.0.0.1` by default; one Compose file that both pulls and builds; `docker-install.sh` no longer clones the repository |
| 14.12 (new) | contexts: `context add`, `use`, `list`, `remove`; data commands by connection address |
| 14.13 (new) | `--ssh` and `--docker` contexts for admin commands |
| 14.15 (new) | the engine listens on `127.0.0.1` by default; upgrade note |
| 14.14 (new) | one page in the docs: choose a way to run, first app, CLI on your computer |
| 17.2 | removed, done by 14.12 and 14.13 |

Order: 14.1, 14.12, 14.13, 14.2 to 14.5, then the rest. This adds 4 steps to 1.0.0 (157 to 161).

## Questions for the owner (answered 2026-12-24: yes to all four recommendations)

1. **CLI on the server.** Keep it there (recommended), or hide it? G.8 of the 1.0.0 plan says all three programs are
   installed together and nobody installs the CLI separately; `--cli` changes the second half.
2. **Remote CLI in 1.0.0 (recommended), or after it** as step 17.2 has it?
3. **Admin commands by SSH only (recommended).** The alternative is an admin API reachable from the internet, which
   decision J-8 rules out.
4. **Listen on `127.0.0.1` by default (recommended)?** Safer, but whoever connects from another machine must then set
   `--host 0.0.0.0`, and anyone upgrading from 0.5 has to be told.
