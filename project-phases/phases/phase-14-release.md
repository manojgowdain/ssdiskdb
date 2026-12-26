# Phase 14: Release 1.0.0 (19 steps; runs after 12, 13 and 18.1–18.11)

> **Order (user, 2026-12-25, later):** the whole phase now, with 14.6 and 14.9–14.11 before the release.
> At the release: tag `v1.0.0`, publish the draft and the image, run `bash deploy/prepare-release.sh`, then 14.7.

> **Performance (plan G.9).** Before release check the G.9 benchmark report, dashboard readings under load and reopening 0.5 data without layout changes.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **14.0 Performance parity follow-up (from 6.20).** Profile the seven
  cache-disabled regressions recorded in benchmarks/results.md (point misses,
  SET, TTL SET, MGET-10, scan-page-100, mixed eight-client and reconnect GET).
  The fixes are Phase 18 (18.1–18.11); this step is the release gate that
  measures them. Fix here only what is still slower (scan-page-100 and
  reconnect GET have no step of their own in Phase 18); preserve 0.5 records,
  authentication and durability.
  Repeat paired release measurements, including three repeated runs to
  distinguish noise, and verify conformance and recovery after tuning.
  **Check:** Rust matches or exceeds Node in each matched configuration,
  with measurements and correctness checks in benchmarks/results.md;
  dashboard interval metrics are verified under load before packaging.
  **Done 2026-12-24:** 36 of 36 comparisons are above Node 0.5 in each of
  three runs, without engine changes ([results](../../benchmarks/results.md)).

- [x] **14.1 Release bundle.** CI job: cargo-dist (server) + goreleaser
  (CLI, dashboard), assembled into `ssdiskdb-<v>-<os>-<arch>.tar.gz|zip`
  with `SHA256SUMS`.
  Also a CLI-only archive `ssdiskdb-cli-<v>-<os>-<arch>`.
  `.github/workflows/bundles.yml` with `deploy/bundle.sh` (plain `go build` and
  `cargo build` instead of cargo-dist and goreleaser) has built and installed every
  bundle on GitHub without a tag. All three programs take their version from the tag;
  `engine/Cargo.toml` stays `1.0.0-dev`. Done with the tag `v1.0.0-rc2` (2026-12-25).
  **Check:** a tag `v1.0.0-rc1` on a fork produces every bundle.
- [x] **14.2 `install.sh` 1.0.** Rewrite `docs/static/install.sh` as in
  G.8 (same URL and env names, 0.x upgrade with backup), with `--cli` for the
  CLI alone. It is `deploy/install/install.sh` until the release; 14.7 copies it
  over the 0.5 one in `docs/static/`.
  **Check:** `shellcheck` passes; fresh install in an Ubuntu container.
- [x] **14.3 `install.ps1` 1.0.** Windows version of 14.2.
  `deploy/install/install.ps1`. A 0.x install is stopped, its data copied to
  `~/.ssdiskdb/backups`, and 1.0 goes on with it, as in `install.sh`.
  `test_upgrade.py` does this with the real 0.5 from npm; it passes on the home PC.
  Passed on the Windows runner (2026-12-25).
  **Check:** a fresh install on a Windows runner.
- [x] **14.4 Installer test matrix.** CI: Ubuntu, Debian, Alpine, Fedora,
  macOS. Install → start → health → upgrade → rollback → uninstall; bad
  checksum aborts; 0.5 install upgrades with a backup.
  Part done: `deploy/install/test-install.sh` passes in Ubuntu 24.04, Debian 12,
  Fedora and Alpine (CLI only, the engine needs glibc). `test_upgrade.py` and the
  `upgrade` job cover macOS, `--service` under systemd and a real 0.5 service. All passed on
  GitHub for `v1.0.0-rc2`.
  **Check:** the matrix is green.
- [x] **14.5 Docker.** New `Dockerfile` (server + dashboard, tiny init),
  the same volume `/data/ssdb-local-db` and port 8971, plus
  `docker-install.sh` updated.
  **Check:** the existing "Data survives restart" CI job passes on the new
  image.
  **Preview done (user, 2026-12-24):** `docker/Dockerfile` (engine, dashboard,
  CLI), `docker/docker-compose.yml` and `docker/test_image.py`; pushed to
  Docker Hub as `manoj20002/ssdiskdb:1.0.0-dev` (linux/amd64).
  Written 2026-12-25: `deploy/install/docker-install.sh` (fetches the Compose file,
  upgrades a 0.5 made by the old script), the CI job (0.5 data survives, then 1.0
  takes over, and back), and `publish-docker.yml` (amd64 and arm64, `latest` only for
  a release). The root `Dockerfile` and compose file are replaced by
  `deploy/prepare-release.sh` at the release, because the live 0.5 installer builds
  them from `main`. The CI run passed. For arm64 at the release:
  the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` (user).
- [x] **14.6 Packages.** `.deb`, `.rpm` and the Homebrew tap formula. The formula is
  attached to the release; a tap repository waits for the user's decision.
  **Check:** install each in a container or on a macOS runner.
- [ ] **14.7 Docs.** Upgrade guide (from 2.7) linked, architecture,
  CLI reference, install pages and README updated for 1.0. Include client
  installation, connection examples and API references for Node, Python,
  Go, Rust and Java. Document the simple canonical SDK URI, the default
  backend gRPC transport, browser REST, standard Redis clients and TLS
  ingress configuration. In README.md,
  replace the "About this branch" box and section (added 2026-12-16) with
  the 1.0 introduction, so the branch notice is not merged into `main`.
  **Check:** `cd docs && npm run build` with no broken links, and
  `grep -c "About this branch" README.md` prints 0.
- [ ] **14.8 Release drill.** On a copy of a real folder (J-6): 0.5 → 1.0
  → 0.5 → 1.0, with conformance after each switch. Then **you** tag
  `v1.0.0`.
  **Check:** the drill log shows green at every switch. Before tagging,
  verify package builds and gRPC conformance for all five remote SDKs,
  existing HTTP compatibility, public REST and standard Redis clients.
  Test the canonical URI against a TLS ingress and confirm REST, gRPC and
  Redis access the same authenticated namespace.
  Drill written 2026-12-25: `conformance/release-drill.mjs`, green on a sample 0.5
  folder with all 18 suites at every switch. TLS ingress: `conformance/ingress/`.
  The ingress run passed in CI. The user skipped the drill on a copy of a
  real folder (2026-12-25): the sample result stands. Left: the tag (user).
- [x] **14.9 Benchmark 2 (owner, 2026-12-22).** `benchmarks/load/` (started in
  18.1): a compiled load generator (Go) with parallel connections drives the 0.5 Node server
  and the Rust engine with the same workloads (get hot, cold and missing,
  set, TTL set, mget/mset 10 and 100, scan pages, mixed read/write; RESP as
  well), at 1, 8 and 64 connections, three runs each. It records ops/s,
  p50/p95/p99, engine CPU and memory, start and reopen time of a large
  folder and disk size, with every reply checked. `benchmarks/results-2.json`
  and `results-2.md` hold the numbers, the hardware and the method.
  **Check:** the run passes its correctness checks on Linux (Docker) and
  Windows, the three runs agree within the reported spread, and the report
  lists every operation with its Rust / Node ratio, slower ones included.
- [x] **14.10 Benchmark in the docs.** `docs/content/architecture/benchmarks.md`
  built from `results-2.json`: how much faster (or not) each workload is,
  latency and resource tables and charts, the method, the hardware and how
  to rerun it. Linked from the performance page, the upgrade guide and the
  README.
  **Check:** `cd docs && npm run build` with no broken links; the numbers
  on the page match `results-2.json`.
- [x] **14.11 Benchmark in the dashboard.** The Overview performance panel
  gets a "Rust engine vs 0.5" view: the published comparison (embedded from
  `results-2.json` at build time) next to this server's live throughput
  and latency.
  **Check:** vitest for the view; checked in Chrome against a running
  engine and dashboard, light and dark, narrow and wide.
- [x] **14.12 Contexts (owner, 2026-12-24).** `ssdiskdb context add|use|list|remove`,
  `--context`, `SSDISKDB_CONTEXT`; data commands by connection address, and the
  short commands `get`, `set`, `del`.
  **Check:** `bash cli/test-context.sh` against a real engine, over gRPC and HTTP.
- [x] **14.13 `--ssh` and `--docker` contexts.** The CLI runs the same command
  on the server; the admin token stays there. Replaces the tunnel of 17.2.
  **Check:** `cli/test-context.sh --docker <image>`: admin and data commands
  in a container, and over SSH with sudo.
- [ ] **14.14 Guide.** One page: choose a way to run, first application, CLI on
  your computer. Written: `docs/content/guides/install-1.0.mdx` (unlisted).
  Left: list and link it at the release (14.7).
  **Check:** the docs build has no broken links; every command on the page was run.
- [x] **14.15 Listen on `127.0.0.1` by default.** The engine and the Compose
  file; `--host` or `SSDISKDB_BIND` opens them. The 0.5 documentation already
  described this default.
  **Check:** `listens_on_this_computer_unless_told_otherwise`.
- [x] **14.16 `ssdiskdb setup` (owner, 2026-12-25).** Asks for what is missing:
  an app with its key, the dashboard admin (generated password), daily backups.
  Prints the connection address and tries it. Never replaces anything.
  **Check:** `bash cli/test-setup.sh`; over SSH and in a container:
  `cli/test-context.sh --docker <image>`.
- [x] **14.17 `ssdiskdb doctor`.** Engine, disk, network and TLS certificate,
  version, apps, dashboard, backups, each with its fix; exit status 1 for a
  problem; `--json`. With an API key only, it checks the connection.
  **Check:** as 14.16.
- [x] **14.18 `ssdiskdb dashboard`.** Opens the dashboard in the browser; an SSH
  tunnel for `--ssh`, the published port for `--docker`.
  **Check:** as 14.16.
