# Project status

> **Agents: update this file every time a step's Check passes** (rules in
> [README.md](README.md)).

**Last updated:** 2026-12-16 (home)
**Branch:** `rust-1.0.0`
**Current phase:** Phase 5: Rust core
**Last step done:** 5.9 String operations
**Next step:** **5.10 Key operations** ([phase-05-rust-core.md](phases/phase-05-rust-core.md))
**Parallel track (user, 2026-12-17):** Phase 7 Go dashboard, in a second
session that edits only `dashboard/` and `phases/phase-07-*.md`. Last done
7.1 HTTP skeleton; next **7.2 Store**. Steps 7.1–7.6 do not need the engine.

## Progress

| Phase | Steps done | State |
|---|---|---|
| [0 Decisions](phases/phase-00-decisions.md) | 1 / 1 | ✅ Done 2026-12-16 |
| [1 Contract](phases/phase-01-contract.md) | 6 / 6 | ✅ Done 2026-12-16 |
| [2 Safety net](phases/phase-02-safety-net.md) | 7 / 7 | ✅ Done 2026-12-16 |
| [3 Scaffolding](phases/phase-03-scaffolding.md) | 2 / 2 | ✅ Done 2026-12-16 |
| [4 LevelDB binding](phases/phase-04-leveldb-binding.md) | 11 / 11 | ✅ Done 2026-12-16 |
| [5 Rust core](phases/phase-05-rust-core.md) | 9 / 42 | ▶ In progress (next: 5.10) |
| [6 Rust server](phases/phase-06-rust-server.md) | 0 / 21 | ⏳ |
| [7 Go dashboard](phases/phase-07-go-dashboard.md) | 1 / 17 | ▶ Parallel track (next: 7.2) |
| [8 Frontend](phases/phase-08-frontend.md) | 0 / 2 | ⏳ |
| [9 Go CLI](phases/phase-09-go-cli.md) | 0 / 14 | ⏳ |
| [10 Node SDK 1.0](phases/phase-10-node-sdk.md) | 0 / 3 | ⏳ |
| [11 Other SDKs](phases/phase-11-other-sdks.md) | 0 / 4 | ⏳ |
| [14 Release 1.0.0](phases/phase-14-release.md) | 0 / 8 | ⏳ (runs before 12 and 13) |
| [12 New modules](phases/phase-12-new-modules.md) | 0 / 5 | ⏳ after 1.0 |
| [13 Security](phases/phase-13-security.md) | 0 / 6 | ⏳ after 1.0 |
| **To 1.0.0** (phases 0–11, 14) | **37 / 138** | |
| **All** | **37 / 149** | |

## Decisions in force (plan section J)

Split SQLite (engine keeps `ssdiskdb-config.sqlite`, dashboard gets
`dashboard.sqlite`) · engine on port 8971, dashboard on 8970 · embedded
Node mode **dropped** · Redis protocol in 1.0 · opens 0.5 folders only ·
Linux, macOS and Windows · dashboard and engine on the same machine.

## Blockers

None.

## Machine notes

- **Office PC (Windows 11):** Node 20.19, Go, Bun 1.3, Deno 2.4 and Docker
  29 work. **Python is broken**: `py` points to a deleted
  `C:\Python314\python.exe` and `python` opens the Microsoft Store. Step 2.2
  needs Python ≥ 3.9: reinstall it from python.org, or run the Python suite
  in Docker.
- **Home PC (Windows 10):** Node 20.20, Bun 1.4.3, Python 3.14.6 (`py` and
  `python`; `python3` is the Store alias), cargo 1.100, Go 1.27.5 and Deno
  2.9.9 (both installed with winget on 2026-12-16; open a new terminal so
  PATH has them). CMake 3.20 comes with the Visual Studio 2019 Build Tools
  (not on PATH; `ssdb-leveldb-sys/build.rs` finds it with vswhere).
  **Missing:** Docker.

## Reminders

- Phases 0–3 are committed and pushed (last: `e1a9592`); CI is green on
  `rust-1.0.0` (all 20 jobs).
- **Work in one Claude session at a time**, without subagents (several
  sessions committed here at once on 2026-12-16).
- A stray line `no` sits under heading E (line 309) of the plan document;
  delete it when you next commit.
