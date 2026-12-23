# Phase 14: Release 1.0.0 (12 steps; runs after 12, 13 and 18.1–18.11)

> **Performance (plan G.9).** Before release check the G.9 benchmark report, dashboard readings under load and reopening 0.5 data without layout changes.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [ ] **14.0 Performance parity follow-up (from 6.20).** Profile the seven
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

- [ ] **14.1 Release bundle.** CI job: cargo-dist (server) + goreleaser
  (CLI, dashboard), assembled into `ssdiskdb-<v>-<os>-<arch>.tar.gz|zip`
  with `SHA256SUMS`.
  **Check:** a tag `v1.0.0-rc1` on a fork produces every bundle.
- [ ] **14.2 `install.sh` 1.0.** Rewrite `docs/static/install.sh` as in
  G.8 (same URL and env names, 0.x upgrade with backup).
  **Check:** `shellcheck` passes; fresh install in an Ubuntu container.
- [ ] **14.3 `install.ps1` 1.0.** Windows version of 14.2.
  **Check:** a fresh install on a Windows runner.
- [ ] **14.4 Installer test matrix.** CI: Ubuntu, Debian, Alpine, Fedora,
  macOS. Install → start → health → upgrade → rollback → uninstall; bad
  checksum aborts; 0.5 install upgrades with a backup.
  **Check:** the matrix is green.
- [ ] **14.5 Docker.** New `Dockerfile` (server + dashboard, tiny init),
  the same volume `/data/ssdb-local-db` and port 8971, plus
  `docker-install.sh` updated.
  **Check:** the existing "Data survives restart" CI job passes on the new
  image.
  **Preview done (user, 2026-12-24):** `docker/Dockerfile` (engine, dashboard,
  CLI), `docker/docker-compose.yml` and `docker/test_image.py`; pushed to
  Docker Hub as `manoj20002/ssdiskdb:1.0.0-dev` (linux/amd64). Left for this
  step: replace the root `Dockerfile` and compose file, `docker-install.sh`,
  the CI job, arm64, and the `latest` tag, which is still the 0.x image.
- [ ] **14.6 Packages.** `.deb`, `.rpm` and the Homebrew tap formula.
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
- [ ] **14.9 Benchmark 2 (owner, 2026-12-22).** `benchmarks/load/` (started in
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
- [ ] **14.10 Benchmark in the docs.** `docs/content/architecture/benchmarks.md`
  built from `results-2.json`: how much faster (or not) each workload is,
  latency and resource tables and charts, the method, the hardware and how
  to rerun it. Linked from the performance page, the upgrade guide and the
  README.
  **Check:** `cd docs && npm run build` with no broken links; the numbers
  on the page match `results-2.json`.
- [ ] **14.11 Benchmark in the dashboard.** The Overview performance panel
  gets a "Rust engine vs 0.5" view: the published comparison (embedded from
  `results-2.json` at build time) next to this server's live throughput
  and latency.
  **Check:** vitest for the view; checked in Chrome against a running
  engine and dashboard, light and dark, narrow and wide.
