# Project status

> **Agents: update this file every time a step's Check passes** (rules in
> [README.md](README.md)).

**Last updated:** 2026-12-16 (home)
**Branch:** `rust-1.0.0`
**Current phase:** Phase 3: Scaffolding
**Last step done:** 3.1 Cargo workspace
**Next step:** **3.2 Go modules** ([phase-03-scaffolding.md](phases/phase-03-scaffolding.md))

## Progress

| Phase | Steps done | State |
|---|---|---|
| [0 Decisions](phases/phase-00-decisions.md) | 1 / 1 | ✅ Done 2026-12-16 |
| [1 Contract](phases/phase-01-contract.md) | 6 / 6 | ✅ Done 2026-12-16 |
| [2 Safety net](phases/phase-02-safety-net.md) | 7 / 7 | ✅ Done 2026-12-16 |
| [3 Scaffolding](phases/phase-03-scaffolding.md) | 1 / 2 | ▶ In progress (next: 3.2) |
| [4 LevelDB binding](phases/phase-04-leveldb-binding.md) | 0 / 11 | ⏳ |
| [5 Rust core](phases/phase-05-rust-core.md) | 0 / 42 | ⏳ |
| [6 Rust server](phases/phase-06-rust-server.md) | 0 / 21 | ⏳ |
| [7 Go dashboard](phases/phase-07-go-dashboard.md) | 0 / 17 | ⏳ |
| [8 Frontend](phases/phase-08-frontend.md) | 0 / 2 | ⏳ |
| [9 Go CLI](phases/phase-09-go-cli.md) | 0 / 14 | ⏳ |
| [10 Node SDK 1.0](phases/phase-10-node-sdk.md) | 0 / 3 | ⏳ |
| [11 Other SDKs](phases/phase-11-other-sdks.md) | 0 / 4 | ⏳ |
| [14 Release 1.0.0](phases/phase-14-release.md) | 0 / 8 | ⏳ (runs before 12 and 13) |
| [12 New modules](phases/phase-12-new-modules.md) | 0 / 5 | ⏳ after 1.0 |
| [13 Security](phases/phase-13-security.md) | 0 / 6 | ⏳ after 1.0 |
| **To 1.0.0** (phases 0–11, 14) | **15 / 138** | |
| **All** | **15 / 149** | |

## Decisions in force (plan section J)

Split SQLite (engine keeps `ssdiskdb-config.sqlite`, dashboard gets
`dashboard.sqlite`) · engine on port 8971, dashboard on 8970 · embedded
Node mode **dropped** · Redis protocol in 1.0 · opens 0.5 folders only ·
Linux, macOS and Windows · dashboard and engine on the same machine.

## Blockers

- **3.2 Go modules: waiting for a push and CI.** `dashboard/` and `cli/` are
  written and the local Check passes in both (`go vet`, `go test ./...`,
  `golangci-lint run` → 0 issues, gofmt clean). The new `go-modules` CI job
  (Linux, macOS, Windows × dashboard, cli) runs after the push. If those 6
  jobs are green, tick 3.2: Phase 3 is then done, and Phase 4 is next.
  `.gitignore` now has `!cli/cmd/ssdiskdb/`: the `*db/` rule was hiding
  the CLI's `main.go` (as it once hid `proto/ssdiskdb/`), so without it the
  commit would miss the entry point and CI would fail.

## Machine notes

- **Office PC (Windows 11):** Node 20.19, Go, Bun 1.3, Deno 2.4 and Docker
  29 work. **Python is broken**: `py` points to a deleted
  `C:\Python314\python.exe` and `python` opens the Microsoft Store. Step 2.2
  needs Python ≥ 3.9: reinstall it from python.org, or run the Python suite
  in Docker.
- **Home PC (Windows 10):** Node 20.20, Bun 1.4.3, Python 3.14.6 (`py` and
  `python`; `python3` is the Store alias), cargo 1.100, Go 1.27.5 and Deno
  2.9.9 (both installed with winget on 2026-12-16; open a new terminal so
  PATH has them). **Missing:** Docker, CMake (Phase 4 needs CMake).

## Reminders

- Phases 0–2 and step 3.1 are committed and pushed (`eb5b0f6`, `2fe4d9b`);
  CI is green on `rust-1.0.0` (all 14 jobs).
- A stray line `no` sits under heading E (line 309) of the plan document;
  delete it when you next commit.
