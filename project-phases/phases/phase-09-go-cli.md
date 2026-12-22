# Phase 9: Go CLI (14 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **9.1 Skeleton.** `cobra` command tree with the same command names and
  help text as `printHelp()` in `sdk/cli/index.ts`; `ssdiskdb version`
  prints CLI, server and dashboard versions.
  **Check:** a golden test of `--help` output.
- [x] **9.2 Paths and config.** Data dir default `~/.ssdiskdb/data` (as the
  0.5 installer) or `--path`; `/etc/ssdiskdb/config.toml`; `ssdiskdb
  config get/set`.
  **Check:** unit tests.
- [x] **9.3 Lifecycle.** `start` (runs server + dashboard in the
  foreground), `stop`, `restart`, `status`, `health`.
  **Check:** start → health ok → stop on Linux and Windows.
- [x] **9.4 Service on Linux.** `service install/uninstall/start/stop/
  status/logs` with systemd units for both binaries.
  **Check:** in a systemd container: install → health → reboot of the
  container → health (`bash cli/service/test-systemd.sh SYSTEMD_IMAGE`).
- [x] **9.5 Service on macOS and Windows.** launchd agent and daemon;
  Windows service or sign-in entry.
  **Check:** on CI runners: install → health → uninstall. The `native-services`
  CI job runs `python cli/service/test-native.py --bundle BUNDLE` on both
  platforms, plus `--daemon` under sudo on macOS.
- [x] **9.6 Data commands.** `db methods`, `db call`, `ttl`, `expire`,
  `persist` through the engine.
  **Check:** `test/cli/cli.sh` data part passes with the Go CLI.
- [x] **9.7 Maintenance.** `info`, `usage`, `check [--repair]`, `compact`,
  `readonly`, `repair` (offline mode).
  **Check:** the ports of `cli-maintenance.test.js` pass.
- [x] **9.8 Backup files.** `backup`, `restore`, `verify`, `export`,
  `import`, `scan`.
  **Check:** backup → verify → restore round-trip.
- [x] **9.9 Backup schedule.** `backups …` subcommands (schedule, retention,
  S3/R2).
  **Check:** against MinIO or another S3-compatible server (run against SeaweedFS 3.97; MinIO could not be pulled).
- [x] **9.10 Accounts and keys.** `credentials`, `subaccount` (dashboard
  store or API), `server` (engine admin).
  **Check:** the ports of `cli.test.js` account parts pass.
- [x] **9.11 Redis migration, part 1.** `migrate commands` and the scanner
  of `sdk/core/migrate/redis.ts`.
  **Check:** tests against a Redis container.
- [x] **9.12 Redis migration, part 2.** `migrate redis` (dry run,
  conflicts, retries, TTLs, report) and `migrate verify`.
  **Check:** the `redis-migration.test.js` scenarios pass.
- [x] **9.13 Self-management.** `self update [--version]`, `self rollback`,
  `self uninstall [--purge-data]`, using the install layout from G.8.
  **Check:** install 1.0.0-rc1 → update to rc2 → rollback → uninstall in a
  container.
- [x] **9.14 CLI test port.** All `sdk/tests/cli*.test.js` and
  `test/cli/*.sh` cases run against the Go CLI.
  **Check:** all green.
