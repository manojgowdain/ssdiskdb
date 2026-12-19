# Phase 17: CLI 2.0 (1.2+, 10 steps)

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).
> Design: [all-in-one, cluster, backups](../../docs/superpowers/specs/2026-12-19-all-in-one-cluster-backups.md)
> section 6. Builds on the 1.0 Go CLI (Phase 9). Rule: everything the
> dashboard can do, the CLI can do, scriptable.

17.1–17.3 and 17.8–17.10 can start right after 1.0. 17.4 needs Phase 15;
17.5 needs Phase 12; 17.6 needs Phase 16.

- [ ] **17.1 Output and scripting.** `--output table|json|yaml`, stable exit
  codes, `--yes`, shell completion for bash, zsh, fish and PowerShell.
  **Check:** golden tests for each format; completion scripts load.
- [ ] **17.2 Contexts.** `context add|use|list|remove`; admin commands
  through an SSH tunnel to the remote machine's local admin API (`--ssh`),
  data commands by URI and API key.
  **Check:** admin and data commands against a container reached over SSH.
- [ ] **17.3 Keys and data.** `keys scan|get|set|del|ttl|type`, values
  shown by type, `--watch`.
  **Check:** every data type reads and writes through the CLI.
- [ ] **17.4 Cluster commands.** `cluster init|join|status|nodes|remove|
  promote|demote|transfer-leader|health|plan`, `node logs|metrics|compact
  <node>`.
  **Check:** grow 1 → 5 nodes and back using only the CLI.
- [ ] **17.5 Module commands.** `queue list|add|stats|retry|purge|dlq`,
  `stream info|groups|pending|tail`, `pubsub pub|sub`, `lock
  list|release`, `rate-limit stats`.
  **Check:** each command against the module's test fixture.
- [ ] **17.6 Backup commands 2.0.** `backup now|list|verify|restore --at`,
  `backup destinations add|test|remove`.
  **Check:** point-in-time restore from MinIO through the CLI.
- [ ] **17.7 Interactive shell.** `ssdiskdb shell`: REPL with completion
  for commands, keys and nodes, history, Redis-style commands.
  **Check:** scripted session test (pty) with completion.
- [ ] **17.8 Live view.** `ssdiskdb top`: ops/s, latency percentiles,
  cache hit rate, memory, disk, nodes and lag.
  **Check:** renders against a loaded server; values match `/metrics`.
- [ ] **17.9 Doctor.** `ssdiskdb doctor`: ports, TLS expiry, clock skew,
  disk space, backup freshness, cluster health, version mismatch, with a
  fix for each problem.
  **Check:** each problem planted in a fixture is reported.
- [ ] **17.10 Setup helpers.** `ssdiskdb compose --nodes N` writes a
  `docker-compose.yml`; `ssdiskdb init` asks a few questions and writes
  `config.toml`.
  **Check:** the generated Compose file comes up healthy.
