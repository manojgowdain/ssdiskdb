# Project status

> **Agents: update this file every time a step's Check passes** (rules in
> [README.md](README.md)).

**Last updated:** 2026-12-18 (home)
**Branch:** `rust-1.0.0`
**Current phase:** Phase 6: Rust server
**Last step done:** 6.2 Auth store
**Next step:** **6.3 Catalog and scoping** ([phase-06-rust-server.md](phases/phase-06-rust-server.md))
**Parallel track (user, 2026-12-17):** Phase 7 Go dashboard, in a second
session that edits only `dashboard/` and `phases/phase-07-*.md`. Last done
7.3 First-run import; next **7.4 Passwords**. Steps 7.1–7.6 do not need the engine.

## Progress

| Phase | Steps done | State |
|---|---|---|
| [0 Decisions](phases/phase-00-decisions.md) | 1 / 1 | ✅ Done 2026-12-16 |
| [1 Contract](phases/phase-01-contract.md) | 6 / 6 | ✅ Done 2026-12-16 |
| [2 Safety net](phases/phase-02-safety-net.md) | 7 / 7 | ✅ Done 2026-12-16 |
| [3 Scaffolding](phases/phase-03-scaffolding.md) | 2 / 2 | ✅ Done 2026-12-16 |
| [4 LevelDB binding](phases/phase-04-leveldb-binding.md) | 11 / 11 | ✅ Done 2026-12-16 |
| [5 Rust core](phases/phase-05-rust-core.md) | 42 / 42 | ✅ Done 2026-12-18 |
| [6 Rust server](phases/phase-06-rust-server.md) | 2 / 21 | ▶ In progress (next: 6.3) |
| [7 Go dashboard](phases/phase-07-go-dashboard.md) | 3 / 17 | ▶ Parallel track (next: 7.4) |
| [8 Frontend](phases/phase-08-frontend.md) | 0 / 2 | ⏳ |
| [9 Go CLI](phases/phase-09-go-cli.md) | 0 / 14 | ⏳ |
| [10 Node SDK 1.0](phases/phase-10-node-sdk.md) | 0 / 3 | ⏳ |
| [11 Other SDKs](phases/phase-11-other-sdks.md) | 0 / 7 | ⏳ |
| [14 Release 1.0.0](phases/phase-14-release.md) | 0 / 8 | ⏳ (runs before 12 and 13) |
| [12 New modules](phases/phase-12-new-modules.md) | 0 / 5 | ⏳ after 1.0 |
| [13 Security](phases/phase-13-security.md) | 0 / 6 | ⏳ after 1.0 |
| **To 1.0.0** (phases 0–11, 14) | **74 / 141** | |
| **All** | **74 / 152** | |

## Decisions in force (plan section J)

Split SQLite (engine keeps `ssdiskdb-config.sqlite`, dashboard gets
`dashboard.sqlite`) · engine on port 8971, dashboard on 8970 · embedded
Node mode **dropped** · Redis protocol in 1.0 · opens 0.5 folders only ·
Linux, macOS and Windows · dashboard and engine on the same machine.

**Application transport (user, 2026-12-18):** one canonical
`ssdiskdb://<api-key>@<host>/<server-id>` URI for backend SDKs (gRPC by
default, public TLS ingress on 443). Browser/HTTP clients use REST
and standard Redis clients use the separate RESP listener. Preserve
existing HTTP routes and explicit compatibility options. See G.3 of the plan.

**Performance (2026-12-18):** See plan G.9. Preserve 0.5 records for 1.0.
Prioritize caching, Bloom filters, batching and persistent gRPC. Measure
throughput, latency percentiles, cache hit rate, CPU, RAM and disk I/O in
the dashboard and benchmarks. Revisit per-element storage after 1.0.

## Blockers

None.

## Machine notes

- **Office PC (Windows 11):** Node 20.19, Go, Bun 1.3, Deno 2.4 and Docker
  29 work. Cargo builds the engine (2026-12-18) after
  `git submodule update --init --recursive`, with
  `CMAKE="C:/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe"`
  and `CMAKE_GENERATOR="Visual Studio 17 2022"`: vswhere `-latest` in
  `ssdb-leveldb-sys/build.rs` picks the VS 18 Build Tools, which have no
  CMake, and CMake 3.31 from VS 2022 does not know the VS 18 generator.
  For conformance, set CONFORMANCE_PYTHON to the path from
  `uv python find --managed-python` (the system py launcher is stale).
  Use Deno 2.9.9 for gRPC. Deno 2.4.5 lacks http2.getDefaultSettings.
- **Home PC (Windows 10):** Node 20.20, Bun 1.4.3, Python 3.14.6 (`py` and
  `python`; `python3` is the Store alias), cargo 1.100, Go 1.27.5 and Deno
  2.9.9 (both installed with winget on 2026-12-16; open a new terminal so
  PATH has them). CMake 3.20 comes with the Visual Studio 2019 Build Tools
  (not on PATH; `ssdb-leveldb-sys/build.rs` finds it with vswhere).
  Use Node 20.20.2 for golden scripts to match the installed better-sqlite3 binary.
  For differential tests, set `SSDB_TEST_NODE20` to the matching Node 20
  executable. See `engine/crates/ssdb-compat/README.md`.
  **Missing:** Docker. Step 5.39 passed on a disposable local Linux container
  under QEMU. Run `engine/crates/ssdb-core/tests/minio.ps1` on a Docker host.

## Reminders

- Phases 0–3 are committed and pushed (last: `e1a9592`); CI is green on
  `rust-1.0.0` (all 20 jobs).
- **Work in one Claude session at a time**, without subagents (several
  sessions committed here at once on 2026-12-16).
- A stray line `no` sits under heading E (line 309) of the plan document;
  delete it when you next commit.
