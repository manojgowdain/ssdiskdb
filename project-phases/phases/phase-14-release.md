# Phase 14: Release 1.0.0 (8 steps; runs before 12 and 13)

> **Performance (plan G.9).** Before release check the G.9 benchmark report, dashboard readings under load and reopening 0.5 data without layout changes.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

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
