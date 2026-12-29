# Project status

> **Agents: update this file every time a step's Check passes** (rules in
> [README.md](README.md)).

**Last updated:** 2026-12-27 (home)
**Branch:** `main` (user, 2026-12-22: `main` now points at the 1.0.0 work, the
old 0.x `main` is kept as tag `main-0.x-backup`; `rust-1.0.0` is the same commit)
**Current phase:** Phase 14 (Release 1.0.0). Phase 18 is complete for 1.0 (18.1–18.11); Phase 13 is complete.
**Last step done:** 14.1, 14.3, 14.4, 14.5 and 14.6 (home, 2026-12-25): the practice release `v1.0.0-rc2` is green on every platform and made a draft release.
**Next step:** **14.8** the user tags `v1.0.0` (the drill on a real 0.5 folder is skipped, user 2026-12-25; the sample-data drill is green). The Docker Hub secrets must be on GitHub first. After that 14.7 and 14.14: publish the draft and merge the local branch `release-1.0.0`.
**AI documentation (user, 2026-12-27):** both sites have a new AI section, `/docs/ai/overview/` on the website and `/ai/overview/` on
js.org; `/ai/` keeps the guide for coding agents. On the branch `ai-docs` in both repositories. Merge the website first, then this repository (CI runs its examples),
then run "Deploy docs". `INFO` had no cluster section, so LangChain's `RedisChatMessageHistory` failed: added 2026-12-29, needs a new server image.
**Websites (user, 2026-12-26):** [Phase 19](phases/phase-19-websites.md) runs beside 14.8: a new product site `ssdiskdb.manojgowda.in` (repository `ssdiskdb/website`), and `ssdiskdb.js.org` stays in `docs/` for JavaScript only. 19.1–19.15 are done: the website has the complete docs, and `docs/` is the JavaScript site, live since 2026-12-27 (user approved it before the tag). Left in **19.16**, after the tag: "preview" becomes "released" on the website.
**Order (user, 2026-12-25, later):** all of Phase 14 now, 14.6 and 14.9–14.11 included. The user creates the tag `v1.0.0`.
**Install and CLI (user, 2026-12-24):** [plan agreed](../docs/superpowers/plans/2026-12-24-install-and-cli.md):
the CLI also installs alone on your own computer (`install.sh --cli`) and works with servers through SSH, Docker
or a connection address; the engine listens on `127.0.0.1` by default. New steps 14.12–14.15; 17.2 is done by them.
**Memory rule (user, 2026-12-24):** RAM only makes the engine faster, always within a limit it chooses itself (`--memory`); data lives on disk and nothing may depend on RAM the way Redis does.
**Server 1.0.1 (user, 2026-12-27):** tag `v1.0.1` on `93424ff`; `manoj20002/ssdiskdb:1.0.1` (also `1.0`, `1`, `latest`) is on
Docker Hub, amd64 only. Backups now hold queues, consumer groups, locks and elections. `1.0.0` stays as it was.
Node client 1.0.1 is on npm and JSR (user); Python and Go stay at 1.0.0.

**Docker 1.0.0 (user, 2026-12-25):** `manoj20002/ssdiskdb:1.0.0` (also `1.0`, `1`, `latest`) is on Docker Hub, amd64 only, rebuilt from `d5e6f31` the same day; the old `latest` is `0.x`. See LOG.
**Docker preview (user, 2026-12-24):** `manoj20002/ssdiskdb:1.0.0-dev` on Docker Hub, built from `docker/Dockerfile`; see step 14.5. Rebuilt and pushed 2026-12-24 from `20ccaff` (with `pread` and Bloom filters), digest `sha256:25618485158e…`.
**18.2:** done 2026-12-24. The default release profile stays (fat LTO was 0.961x); release builds pass in CI on Linux, macOS and Windows.
**Deferred:** 18.12–18.13 until after 1.0.
**Phase 11 (2026-12-22):** done in a parallel session in the same tree, not committed.
After a change of `data.proto`, regenerate every copy: `python
python-sdk/scripts/generate_proto.py` (Python and Java), `cargo run -p
ssdiskdb-codegen` in `rust-sdk/`, protoc-gen-go v1.36.6 / protoc-gen-go-grpc
v1.5.1 for `go-sdk/internal/pb`, and `sync-proto`/`embed-proto` in both Node
packages. The clients do not have Pub/Sub methods yet. ([phase-12-new-modules.md](phases/phase-12-new-modules.md))
**Order change (user, 2026-12-22, later):** Phases 12 and 13 run now, before
14.9–14.11 and Phase 11 ("start with phase 12 and 13, complete them; once done
we go to 10 and 11": 10 is done, read as 14.9–14.11 and 11; confirm with the user).
Phase 12 steps are split into lettered sub-steps (12.1a…), each with its own Check;
the parent step is ticked when all its sub-steps are.
**Dashboard track (user, 2026-12-17):** Phase 7 (Go dashboard backend) is
complete (17 / 17). Phase 8 is complete.
**Order change (user, 2026-12-22):** Phase 10 (Node SDK 1.0) runs now, before
9.7–9.14. The 0.x package moved from `node-sdk/` to `legacy/node-0.x/` (no new
work; CI, Docker image, release, conformance and engine test scripts use it
there). `node-sdk/` is now the 1.0 client only: gRPC and HTTP transports, types,
no engine, server, dashboard or CLI.
**New steps (user, 2026-12-22):** 10.4 transport option (`connect(uri, { type: "grpc" | "http" | "https" })`, browsers default to HTTPS) and 14.9–14.11 benchmark 2 published in the docs and the dashboard (plan G.3 and G.9). Order: finish 9.13–9.14, then 10.4, then 14.9–14.11, then Phase 11.
**New phase (user, 2026-12-22):** [Phase 18, performance fixes](phases/phase-18-performance.md),
13 steps. 18.1–18.11 run after Phase 13 and before Phase 14, so 14.9–14.11
measure the improved engine; they count towards 1.0.0. 18.12–18.13 (new list
and set layout) wait until after 1.0. The user agreed to this order.
**Docs deploy (user, 2026-12-22):** automatic deploy on push to `main` is paused
in `.github/workflows/deploy-docs.yml`; the user publishes docs by hand when ready.

## Progress

| Phase | Steps done | State |
|---|---|---|
| [0 Decisions](phases/phase-00-decisions.md) | 1 / 1 | ✅ Done 2026-12-16 |
| [1 Contract](phases/phase-01-contract.md) | 6 / 6 | ✅ Done 2026-12-16 |
| [2 Safety net](phases/phase-02-safety-net.md) | 7 / 7 | ✅ Done 2026-12-16 |
| [3 Scaffolding](phases/phase-03-scaffolding.md) | 2 / 2 | ✅ Done 2026-12-16 |
| [4 LevelDB binding](phases/phase-04-leveldb-binding.md) | 11 / 11 | ✅ Done 2026-12-16 |
| [5 Rust core](phases/phase-05-rust-core.md) | 42 / 42 | ✅ Done 2026-12-18 |
| [6 Rust server](phases/phase-06-rust-server.md) | 21 / 21 | ✅ Done 2026-12-20 |
| [7 Go dashboard](phases/phase-07-go-dashboard.md) | 17 / 17 | ✅ Done 2026-12-21 |
| [8 Frontend](phases/phase-08-frontend.md) | 2 / 2 | ✅ Done 2026-12-21 |
| [9 Go CLI](phases/phase-09-go-cli.md) | 14 / 14 | ✅ Done 2026-12-22 |
| [10 Node SDK 1.0](phases/phase-10-node-sdk.md) | 4 / 4 | ✅ Done 2026-12-22 |
| [11 Other SDKs](phases/phase-11-other-sdks.md) | 7 / 7 | ✅ Done 2026-12-22 |
| [14 Release 1.0.0](phases/phase-14-release.md) | 16 / 19 | ⏳ next: 14.8 |
| [12 All-in-one modules](phases/phase-12-new-modules.md) | 9 / 9 | ✅ Done 2026-12-23 |
| [13 Security](phases/phase-13-security.md) | 7 / 7 | ✅ Done 2026-12-24 |
| [15 Cluster](phases/phase-15-cluster.md) | 0 / 21 | ⏳ after 13 |
| [16 Backups 2.0](phases/phase-16-backups.md) | 0 / 8 | ⏳ after 15 (16.1–16.5 can go earlier) |
| [17 CLI 2.0](phases/phase-17-cli.md) | 1 / 10 | ⏳ after 16 (parts can go earlier; 17.2 done) |
| [18 Performance fixes](phases/phase-18-performance.md) | 11 / 13 | ✅ 18.1–18.11 done 2026-12-24; 18.12–18.13 after 1.0 |
| [19 Two websites](phases/phase-19-websites.md) | 15 / 16 | ⏳ js.org is live; 19.16 finishes after the tag |
| **To 1.0.0** (phases 0–11, 14, 18.1–18.11) | **161 / 164** | |
| **All** | **185 / 237** | |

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
6.20 measured 29/36 comparisons at or above Node. All cache-enabled rows
were faster; the seven slower cache-disabled rows are above Node since
Phase 18 (14.0: 36/36 in three runs). See
[benchmarks/results.md](../benchmarks/results.md). Admin Stats now exposes
performance.sampledAtMs, process counters and latencyHistogram;
the dashboard uses private admin TCP on 8973 (public gRPC is 8972).

**Roadmap after 1.0 (user, 2026-12-19):** SSDiskDB as all-in-one (no
Kafka, NATS, BullMQ or lock service needed), a 3- or 5-node Raft cluster
(every node equal, automatic leader, no dedicated load-balancer node), and
backups 2.0 (S3/R2 presets, retention by age, verify and alert,
point-in-time restore). Nodes find each other (peer list, DNS, Docker
auto-bootstrap), one dashboard manages the whole cluster, and CLI 2.0
(Phase 17) can do everything the dashboard can. See
[the spec](../docs/superpowers/specs/2026-12-19-all-in-one-cluster-backups.md)
and plan section K. Phase order after 1.0: 15, 16, 17 (12 and 13 were moved
ahead of the release); 18.12–18.13 are not placed yet.

## Blockers

- **arm64 image** (user): add the secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN`, then rerun "Publish Docker image" of `v1.0.1`.


## Machine notes

- **Release profile experiment (office, 2026-12-23):** candidate `CARGO_PROFILE_RELEASE_LTO=fat` and `CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1` built in 6m40s vs 4m53s for default, with a smaller binary. [Comparison](../benchmarks/results-perf-release-profile.md) includes all 180 network samples, 14 disjoint gains, 7 disjoint losses and 39 overlaps. Retained the default Cargo profile due to measured RESP and aggregate regressions; restored the baseline executable (SHA-256 matches the baseline report). `.github/workflows/ci.yml` now includes a release build in each engine matrix job. Once CI passes on the user's pushed revision, tick 18.2 and continue 18.3.

- **Phase 18 baseline (office, 2026-12-23):** release build on Windows 11, i5-12450H (12 logical cores), 15.65 GiB RAM. Build: `cargo build --release --locked -p ssdb-server` (4m53s cold), `cargo build --release --locked -p ssdb-core --example perf_layers`, `cd benchmarks/load && go build -o ../../engine/target/load-bench.exe .`; run `python -B benchmarks/load/run.py --duration 1500ms --layer-count 10000`. Use the managed UV Python executable here. The full baseline is [results-perf.md](../benchmarks/results-perf.md) and [results-perf.json](../benchmarks/results-perf.json), 180 network samples and 36 layer samples from three runs. The runner can resume completed durability groups after interruption. The configuration fixture is migrated to schema v2 in disposable directories, and tracing is disabled. Compare on this host using `benchmarks/load/compare.py` and the measured ranges; some rows are noisy. The user confirmed 18.12–18.13 remain deferred until after 1.0.

- **Tracing and test setup (office, 2026-12-23):** the user approved the new OpenTelemetry crates and Go modules. Tracing is opt-in via `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` (OTLP/gRPC); leave these unset for the Phase 18 baseline. A local collector test runs with `SSDB_TRACE_ENGINE` set to the freshly built engine binary, also through the Playwright `OTLP tracing` suite. Rebuilt `node-sdk/dist` for Playwright, corrected the ignored `test/node` and `test/bun` package links with `npm install --no-save --package-lock=false ../../legacy/node-0.x`, and installed `grpcio` and `protobuf` in the ignored Python conformance venv. The 14 selected Node, Python, Go, Bun and Deno conformance suites passed. Rust SDK and Java conformance suites were not run in this step.

- **Windows and macOS services (2026-12-22):** Windows Task Scheduler sign-in
  registration was tested with freshly built native binaries, a unique test
  service home and four disposable ports. No test task remains installed.
  macOS LaunchAgents are selected as an ordinary user and LaunchDaemons under
  sudo. A system daemon runs as the invoking non-root user (or the existing
  account named by `SSDISKDB_SERVICE_USER`). Native service tests can use
  `SSDISKDB_SERVICE_HOME` and the engine/dashboard port environment variables
  to isolate state and listeners. CI run #120 (`22017f4`) passed the
  `native-services` job on macos-latest (LaunchAgents and, under sudo,
  LaunchDaemons) and windows-latest. The normal Docker dashboard remains
  running separately.

- **CLI checks in Docker (user, 2026-12-22: test in local Docker like GitHub
  Actions):** run `ssdiskdb-dev:f55dc52b481f` with the repo mounted read-only
  at `/src`, volumes `ssdb-cargo-target:/cache/target`,
  `ssdb-cargo-registry:/usr/local/cargo/registry`, `ssdb-go-cache:/root/go`,
  and `PATH=/usr/local/cargo/bin:/usr/local/go/bin:$PATH`
  `CARGO_TARGET_DIR=/cache/target GOFLAGS=-buildvcs=false`. Build
  `ssdiskdb-server` and the CLI there, copy only the scripts you need (strip
  CR) instead of `test/`, which is 105 MB of small files and very slow over
  the bind mount, then `bash cli/test-data.sh`.

- **Office ports (2026-12-22):** the old 0.x Node service (npm
  `@manojgowdain/ssdiskdb`, Task Scheduler) holds 8971/8972/6379 on the host,
  and `ssdiskdb` on PATH is the 0.x CLI: its `credentials` command does not
  touch the 1.0 dashboard. The Docker dev container publishes the dashboard on
  8970 but the 1.0 engine on random host ports (54021 HTTP, 54022 gRPC on
  2026-12-22). Its dashboard admin was created through the setup page.

- **Linux services (2026-12-22):** Windows Docker Desktop can run a private
  cgroup namespace systemd test container. `bash cli/service/test-systemd.sh
  ssdiskdb-systemd-check:9.4` passed with a clean container using the final CLI,
  Rust server and Go dashboard. The image is local to the office Docker engine.
  The test requires systemd, curl, Python 3 and all three binaries installed
  in `/usr/local/bin`. It checks enablement, startup, both health endpoints,
  user permissions, service logs, stop/start, reinstall, container reboot,
  account and token persistence, and uninstall with data preserved.

- **Office Docker validation (2026-12-22):** Linux development image
  `ssdiskdb-dev:f55dc52b481f` builds the Rust engine, Go dashboard and CLI,
  embedded React UI and Node SDK. The background dashboard is healthy at
  `http://127.0.0.1:8970` in `ssdiskdb-dev-6642f9-local`, using a dedicated
  test volume. Rust, Go, React, Node, all ten cross-language conformance
  suites, live dashboard, remote isolation, CLI lifecycle, RESP TLS/mTLS
  and 1 GiB backup streaming checks passed. See the latest [LOG](LOG.md)
  entry for counts and test limitations.

- Home dashboard checks use disposable engine and dashboard folders. Run
  `python dashboard/test-remote.py` for remote isolation and admin gRPC, and
  `python dashboard/test-ui.py` for React against the Go and Rust processes.
  (Set `NO_COLOR=1` if the engine emits ANSI codes into the piped startup line.)
  Set `SSDB_TEST_LARGE_BACKUP=1` to run the separate 1 GiB backup memory check.
  The dashboard defaults to a 32 MiB Go runtime soft memory budget, overridable
  with `GOMEMLIMIT`.

- **Office PC, Node (2026-12-29):** PATH now has Node 22; `better-sqlite3` in `legacy/node-0.x` was rebuilt for it. After a Node change, an
  error with `NODE_MODULE_VERSION` means: run `npm rebuild better-sqlite3` there.
- **Office PC (Windows 11):** Node 20.19, Go, Bun 1.3, Deno 2.4 and Docker
  29 work. Cargo builds the engine (2026-12-18) after
  `git submodule update --init --recursive`, with
  `CMAKE="C:/Program Files (x86)/Microsoft Visual Studio/2022/BuildTools/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe"`
  and `CMAKE_GENERATOR="Visual Studio 17 2022"`: vswhere `-latest` in
  `ssdb-leveldb-sys/build.rs` picks the VS 18 Build Tools, which have no
  CMake, and CMake 3.31 from VS 2022 does not know the VS 18 generator.
  For conformance, set CONFORMANCE_PYTHON to the path from
  `uv python find --managed-python` (the system py launcher is stale).
  Use Deno 2.9.9 for gRPC. Deno 2.4.5 lacks http2.getDefaultSettings (the user
  upgraded the office PC to 2.9.9 on 2026-12-22).
- **Java (2026-12-22, home):** JDK 17 is installed, Maven is not on PATH. Set
  `CONFORMANCE_MAVEN` to a `mvn.cmd` (`~/.maven/maven-3.9.15/bin/mvn.cmd` at home) for the `java` conformance suites.
  Since `17866a6` they need Java 25: without a JDK 25, set `JAVA_HOME` to the one inside the VS Code Java
  extension (`~/.vscode/extensions/redhat.java-*/jre/25*`), which has `javac`.
  They install `io.github.manojgowdain:ssdiskdb:1.0.0` into `~/.m2`.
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
