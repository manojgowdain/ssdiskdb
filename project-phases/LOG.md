# Session log

Newest first. One entry per step (or per session when it set things up).
Agents add an entry at the top every time a step's Check passes, or when a
step stops on a blocker.

<!-- Template:
## YYYY-MM-DD · Step N.M: <title> · <office|home>
- **Changed:** files
- **Check:** `command` → result
- **Notes for next session:** …
-->

## 2026-12-29 · Fixes after the test round; client releases prepared, not published (user, no step) · office
- **Engine:** a client's `getAllKeysPage` search no longer matches its own server ID in the stored key (`scan.rs`; 0.5 still does); `INFO` has
  `# Cluster` with `cluster_enabled:0`. Tests: `scope.rs`, `engine-http.spec.ts`, `resp-transactions.spec.ts`. Both need a new server image.
- **Playwright:** `lib/stack.ts` rebuilds the dashboard UI when its source is newer than `dist`.
- **Versions prepared:** Node 1.0.2, Python 1.0.1, Go 1.0.1 (changelog only; released from `ssdiskdb-go`): README changes, no code. Rust 1.0.0
  (was rc.1). Java stays 1.0.0. After Rust and Java are out, remove "not on crates.io / Maven Central yet" in the READMEs and on the website.
- **Website checkout (`../ssdiskdb-website`, branch `ai-docs`), not committed:** queues, topics, locks and messages on the Python, Go and Rust pages.
- **Check:** clippy and fmt clean; engine 200 passed; Playwright api and dashboard 83 passed, 1 skipped; conformance node, shared, python and go
  (gRPC too); Node 19, Rust 20; `npm pack`, `twine check --strict` and `cargo publish --dry-run` pass; website build passes.
- **Not run:** `RedisChatMessageHistory` itself against the new `INFO`; the Java publish workflow (it has never run).

## 2026-12-29 · Test round on `ai-docs`; SDK READMEs corrected (user, no step) · office
- **Changed:** READMEs of the five clients: queues, topics, locks, leader election and `publish`/`request` (Python and Go said Pub/Sub
  was not available; Java does not have these helpers and now says so); Rust and Java say they are not published yet. Root `README.md`:
  Node install without `@0.5`, step counts, Phase 13. `docs/content/ai/limits-and-usage.md`: `retryAfter` is milliseconds.
  `java-sdk` `IntegrationTest`: searches `:d`, so it also passes with the server ID `sdk-test` that the README suggests.
- **Check:** engine fmt, clippy and tests; all five clients (Java in a Maven container against the image 1.0.1, gRPC and HTTP); conformance
  16 suites (not Java); release drill green at all four switches; 0.x 288 of 288; Playwright api and dashboard, five CLI and OTLP suites; docs build,
  `check:ai` 56, `check:examples` 38, `check:frameworks` 5; image 1.0.1 17 of 17; the AI pages in Chrome. The new README programs
  of Node, Python, Go and Rust ran over gRPC and HTTP.
- **Notes for next session:** what this round found is fixed in the entry above.

## 2026-12-27 · AI documentation on both sites (user) · home
- **Changed:** website checkout: `content/ai/` (48 pages with the category pages), `/ai/`, home page, menu, roadmap, limitations,
  `llms.txt`, `check-site.mjs`, `CardGrid`. Here: `docs/content/ai/` (7 pages), menu, home page, `llms.txt`, `check-site.mjs`,
  `docs/scripts/check-ai-examples.mjs` (new, `npm run check:ai`, in CI), `engine.mjs` (also opens a Redis port). Both sites use
  the new dependency `@docusaurus/theme-mermaid`.
- **Check:** both `npm run build` pass. `check-ai-examples.mjs --frameworks`: website 65 programs, js.org 4, 0 failed; `check:examples ai/`
  9, 0 failed. CrewAI ran in a Python 3.13 container; Go, Rust, curl and the Ollama programs (with a stand-in for Ollama) by hand;
  20 programs also with the 0.5 server. Chromium: all 47 diagrams render, no page is wider than a phone.
- **Notes for next session:** `INFO cluster` answers without `cluster_enabled`, so LangChain's `RedisChatMessageHistory` stops with a
  KeyError; an engine fix would be small. No framework has an official package; the AI roadmap marks them all as planned.
  Programs that need a framework do not run in CI: use `--frameworks` with `SSDISKDB_AI_PYTHON` and `SSDISKDB_AI_NODE`.

## 2026-12-27 · Release 1.0.1: image, tag and website (user) · home
- **Changed:** Docker Hub `1.0.1`, `1.0`, `1`, `latest` (built here from `a0a23fe`); tag `v1.0.1` on `93424ff`; website install
  and backup pages; `node-sdk` version 1.0.1 (clearer errors, not on npm yet); the 0.x copy of the dashboard UI.
- **Check:** CI 29 of 29 on `93424ff`; `docker/test_image.py` 17 of 17 on the published image; `test/release` on 1.0.1,
  upgraded from 1.0.0 data: CLI 13 of 13, SDKs 148 of 148, Redis port 6 of 6.
- **Notes for next session:** changing `dashboard/web` needs `npm run build:dashboard` in `legacy/node-0.x`, or CI fails.
  The Python and Go clients have no code changes since 1.0.0 and keep that version.

## 2026-12-27 · Release test of the published 1.0.0, and three fixes (user) · home
- **Changed:** `test/release/` (new: tests of the Docker Hub image and the published Node, Python and Go clients).
  Engine: backups, exports and the integrity check now cover queues, consumer groups, locks and elections
  (`keys.rs`, `backup.rs`, `exchange.rs`, `integrity.rs`). Dashboard: operations that only read are no longer in the
  audit log, writes show their name; Pub/Sub and Back up now texts. `playwright/tests/api/backups.spec.ts` (new) and
  `flows.spec.ts`. Website checkout: backup and audit log pages (not pushed).
- **Check:** published 1.0.0: SDKs 148 of 148, CLI 12 of 13 (queues lost by a restore), Redis port 6 of 6. After the
  fixes: ssdb-core and ssdb-server tests, clippy, dashboard `go test`, 105 web tests, Playwright api and dashboard
  81 passed, 1 skipped.
- **Notes for next session:** the published 1.0.0 image has the backup bug, so the fix needs a new image. A backup with
  queues made by the fixed engine is refused by 1.0.0 and 0.5 ("Unknown backup key").

## 2026-12-27 · Step 19.16, first part: js.org is live, JavaScript only (user) · home
- **Changed:** website `ab3eeae` and this repository `18110b5` pushed; "Deploy docs" #20 ran on `main`.
- **Check:** live: 52 js.org pages and 224 old URLs answer, and all 224 targets on the website answer; the install
  scripts did not change. Not ticked: the website still says "preview" until the 1.0.0 tag.

## 2026-12-26 · Website /ai/ page; full 0.5 (legacy) section for js.org (user) · home
- **Changed:** website checkout: new `/ai/` (install and use from any language, for AI agents); links and `llms.txt`
  lead there. Here: `docs/content/legacy/` (8 pages, `embedded.md` moved there), `docs/website.mjs` (`/ai/` keeps its
  path), `docs/scripts/check-site.mjs`, menu, home page, `llms.txt`, README links. Publish the website before js.org.
- **Check:** both `npm run build` pass (js.org 52 pages, 224 moved pages; website 0 errors); 10 legacy programs pass with
  the local 0.5 build, 9 of 10 with the published 0.5.0; the JavaScript, Python, Go and HTTP code of `/ai/` ran with
  the published 1.0.0 clients against the published 0.5.0 server. CI on `d1e002f`: 29 of 29 jobs green.
- **Notes for next session:** the published 0.5.0 has no `rateLimit`, and its gRPC fails from ES modules started outside
  the project folder ("protobuf schema is missing"); both are fixed in the unpublished 0.5.1. The Windows service job
  failed once on `ba8776d` and passed on `d1e002f`: intermittent, cause unknown.

## 2026-12-26 · Security check of the dependencies before the 1.0.0 tag (user) · home
- **npm:** `node-sdk`, the 0.x package, `dashboard/web`, `playwright` and `test/node`: no known vulnerability. `docs/`: 42 packages of the Docusaurus build tools; nothing of them is in a released package.
- **Changed:** `cli/` and `dashboard/`: grpc 1.86.0, x/net 0.65.0, x/crypto 0.62.0, x/text 0.45.0, OpenTelemetry 1.48.0. `engine/`: quick-xml 0.41.
- **Check:** `govulncheck ./...`: CLI 7 and dashboard 10 reachable vulnerabilities before, 0 after. Go tests pass; Playwright `api` and `dashboard` 80 passed, CLI and OTLP suites 6 passed; `object_storage` tests 6 passed.
- **Open, needs a decision:** `go-sdk` asks for grpc 1.72 (7 reachable vulnerabilities). The fixed grpc needs Go 1.25, and the SDK promises Go 1.23. Engine: SQLite in rusqlite 0.32 and `time` 0.3.45 need a higher minimum Rust than 1.85; opentelemetry_sdk 0.27 needs 0.32.
- **Not checked:** the Python and Java clients.
- **CI:** `d3142e2` failed only on the embedded 0.x dashboard copy; fixed in `ba8776d`.

## 2026-12-26 · Step 19.15: links, redirects and tests; clear errors for multi() · home
- **Changed:** links in the READMEs, package metadata, CLI, dashboard and engine; CI job `docs`; `playwright/tests/suites/docs.spec.ts` and `sdks.spec.ts`. The website's Node.js, transactions and batch pages no longer promise MULTI/EXEC.
- **Node client (user), not published:** `multi`, `exec`, `discard`, `watch`, `unwatch`, `pubsubChannels` and `pubsubNumsub` are deprecated, and their error names what to use (`atomic()` or a Redis library). They never worked over gRPC or HTTP. For the next npm version.
- **Check:** full Playwright run: 110 passed, 2 failed, 4 skipped (three need Maven). Both failed suites were run again alone: 0.x package 288 of 288; dashboard web 104 of 105. `node-sdk` 19 of 19.
- **Known:** `dashboard/web/src/pages/Keys.test.tsx` "counts down, and says never" passes or fails between equal runs on this busy PC: it waits only one second for the first page. The file is unchanged since `d5775e7`.
- **Push (user):** the user asked for this work to be committed and pushed.

## 2026-12-26 · Steps 19.9–19.14: complete docs on the website, ssdiskdb.js.org for JavaScript only · home
- **Decision (user):** the complete docs, every language included, are on ssdiskdb.manojgowda.in; ssdiskdb.js.org has only JavaScript.
- **19.9:** `ssdiskdb/website` commit `fb0064c`: all docs, language pages, blog and search. Live; every page of the old js.org sitemap has a counterpart.
- **19.10–19.14, in `docs/`:** 45 pages: install, runtimes, 8 examples, 5 frameworks, API reference, upgrade, 0.5 embedded database. New scripts: `engine.mjs`, `generate-js-api.mjs`, `check-examples.mjs` (rewritten), `check-frameworks.mjs`.
- **Check:** `npm run build` → 45 pages, 224 redirects, all 113 client methods documented, 0 SEO errors; `check:examples` → 22 programs, 0 failed; `check:frameworks` → 5 applications, 0 failed; `api:reference -- --check` → up to date; every redirect target is a live page.
- **Found:** in the 1.0 Node client `multi`, `exec`, `discard`, `watch`, `unwatch`, `pubsubChannels` and `pubsubNumsub` always throw, over gRPC and HTTP, although they are in the types. The JavaScript docs say so. `geodist` for a missing member answers `undefined` over gRPC and throws over HTTP.
- **Found:** keys of a 0.5 embedded database are not visible to a 1.0 client until they are renamed to `client:<server-id>:<key>`. The upgrade page has a script for it, tested with seven data types.
- **Fixed:** `generate-api-reference.mjs` called the 0.5 HTTP port with the 1.0 Python client, which uses gRPC. It now writes the website's pages and reproduces them without a difference.
- **Notes for next session:** CI needs `ssdiskdb/website` (public) for the benchmark page and the Python and Go examples. The branch `release-1.0.0` edits docs pages that are now on the website: make those edits there at the release. `docs/seo/keywords.mjs` still names pages that moved. The js.org blog feeds (`/blog/rss.xml`, `/blog/atom.xml`) end; XML cannot redirect.

## 2026-12-26 · Steps 19.1–19.8: ssdiskdb.manojgowda.in is live · home
- **Made:** the public repository `ssdiskdb/website` (nine pages, commit `f68fc84`), GitHub Pages from Actions with HTTPS enforced, and two Cloudflare records: `CNAME ssdiskdb` to `ssdiskdb.github.io` (DNS only) and the `TXT` record that verifies the domain for the organization.
- **Check:** build, typecheck and 54 external links pass; the deploy workflow is green; every page answers 200 over HTTPS; the performance numbers equal the benchmark page, and `docs_page.py --check` passes. Seen in Chrome in light and dark; no page overflows at 390 px.
- **Not run:** the Docker commands of the install page, because Docker was not running. Run them once.
- **Notes for next session:** until 19.9 the Docs and Blog links lead to ssdiskdb.js.org.

## 2026-12-26 · Phase 19 added: two websites (user) · home
- **Changed:** `project-phases/phases/phase-19-websites.md` (16 steps), `STATUS.md`.
- **Decision (user):** a new public repository `ssdiskdb/website` for `ssdiskdb.manojgowda.in`; `ssdiskdb.js.org` stays in this repository, for JavaScript only.

## 2026-12-25 · Step 14.8: real-folder drill skipped (user), not ticked · home
- **Decision (user):** no drill on a copy of a real 0.5 folder. The upgrade is proven on sample data only.
- **Check:** CI and CodeQL are green on `cfaee88`.
- **Left:** the Docker Hub secrets on GitHub, then the user's tag `v1.0.0`.

## 2026-12-25 · Steps 14.1, 14.3, 14.4, 14.5, 14.6: practice release green · home
- **Check:** `bundles.yml` for the tag `v1.0.0-rc2` (`d5e6f31`), 23 of 23 jobs: bundles for five platforms; installs on Ubuntu, Debian, Fedora, Alpine (CLI) and Windows; upgrade from 0.5 on Linux, macOS and Windows; `.deb` and `.rpm` also under systemd on x64 and arm64; Homebrew on both Macs; a draft release with every file. 14.5: the Docker job of CI on the same commit.
- **Notes for next session:** the draft `SSDiskDB 1.0.0-rc2` can be deleted after the release; do not publish it. Left in Phase 14: 14.8 (real folder, then the user's tag), 14.7 and 14.14 (local branch `release-1.0.0`).

## 2026-12-25 · Docker image 1.0.0 rebuilt and pushed again (user) · home
- **Pushed:** `manoj20002/ssdiskdb` tags `1.0.0`, `1.0`, `1` and `latest`, digest `sha256:b83c81e9fdca…`, linux/amd64 only, built from `d5e6f31` (CI green). It replaces `sha256:cce6588f6bd3…`. `0.x` is unchanged.
- **Check:** `python docker/test_image.py ssdb-new:1.0.0` → 17 passed before the push; the digests read back from Docker Hub match.
- **Practice tags:** `v1.0.0-rc1` built, installed and upgraded on every platform; only the last line of the Homebrew check was wrong (fixed). `v1.0.0-rc2` pushed on `d5e6f31`.

## 2026-12-25 · Steps 14.9, 14.10, 14.11: benchmark 2, in the docs and in the dashboard · home
- **Changed:** `benchmarks/load/` (`main.go`, `versus.py`, `docs_page.py`), `benchmarks/results-2.json` and `.md`, `docs/content/architecture/benchmarks.md` with two charts, `dashboard/web` (Overview: "Rust engine vs 0.5"), `playwright/tests/dashboard/engine-comparison.spec.ts`, a check in the CI job `docs`.
- **Result (medians of three runs, every answer checked):** 1.0 is faster in 64 of 66 measurements on Windows and 66 of 66 on Linux (Docker on the same laptop), usually 1.4 to 5 times.
- **Slower or worse:** `MGET` of 100 keys over the Redis protocol on Windows with 1 and 8 connections (0.83x); the slowest 1% of `MSET` of 100 keys with 64 connections (523 against 136 ms on Windows, 614 against 115 ms on Linux). Both are on the docs page.
- **Check:** docs build without broken links and `docs_page.py --check`; vitest 105 passed; Playwright `engine-comparison` and `performance-under-load`; 0.x tests 288 of 288.
- **Notes for next session:** the laptop was in normal use during the runs. After new results run `versus.py --report`, `docs_page.py`, the dashboard build and `legacy/node-0.x/scripts/embed-dashboard-ui.cjs`.
- **Also:** CI on `9e9428f` is green, and the practice tag `v1.0.0-rc1` points at it.

## 2026-12-25 · Docker image 1.0.0 published for production (user) · home
- **Pushed (user's decision):** `manoj20002/ssdiskdb` tags `1.0.0`, `1.0`, `1` and `latest`, digest `sha256:cce6588f6bd3…`, linux/amd64 only. Built from the working tree on top of `e3ebbdb`, before that code was committed and before the `v1.0.0` tag.
- **The old `latest`** is kept as `0.x`, digest `sha256:57c0163eedf4…`. It calls itself 1.0.2, keeps its data directly in `/data` and has a default password. 1.0 looks in `/data/ssdb-local-db`, so on such a volume it starts empty and leaves the old data unread.
- **Check:** `python docker/test_image.py manoj20002/ssdiskdb:1.0.0` → 17 passed, before the push and again on the image downloaded from Docker Hub.
- **Notes for next session:** `publish-docker.yml` at the tag `v1.0.0` would replace these tags (and add arm64).

## 2026-12-25 · Steps 14.1, 14.3, 14.4, 14.5, 14.8: written, waiting for GitHub (none ticked) · home
- **Order (user):** these first, then 14.7 with 14.14; 14.6 and 14.9–14.11 after the release.
- **Installers and 0.x:** before, `--service` started 1.0 with an empty folder on Linux, `install.ps1` ignored 0.x and would have opened its data without a copy, and an upgrade left the old engine running. Now: 0.x is stopped, its data copied, 1.0 continues with it (`ssdiskdb service install --from <folder>`), and the 0.x service is removed so it cannot take the ports back.
- **Added:** `deploy/install/test_upgrade.py`, `docker-install.sh`, `deploy/prepare-release.sh`, `publish-docker.yml`, `conformance/release-drill.mjs`, `conformance/ingress/`; CI jobs for each. `conformance/run.mjs --rust` tries other ports when one is taken (the Java failure in CI).
- **Check (Windows, this PC):** `test-install.ps1` 16/16; `test_upgrade.py` with the real 0.5 from npm passed; release drill on `v0.5-full` green at all four switches with all 18 suites, 233 of 233 records unchanged; node-sdk 18, 0.x 287, engine 44 and the CLI's Go tests passed.
- **Not run yet:** everything that needs Linux, macOS or Docker.
- **Correction:** this PC does have Maven (`~/.maven`) and JDK 25 (inside the VS Code Java extension).

## 2026-12-25 · Java publishing prepared, not published (user) · home
- **Added:** Maven profile `release` (signing, upload to Maven Central, a person presses Publish) and `.github/workflows/publish-java.yml` (tag `java-v1.0.0`; "Run workflow" builds and signs only). Java version set to 1.0.0.
- **Not run yet:** neither the profile nor the workflow.
- **Waiting for the user:** the `io.github.manojgowdain` namespace (sign in to Maven Central with GitHub), a signing key, and the four repository secrets named in the workflow.
- **Then:** practice run, push the tag, Publish in the portal, and remove the "not on Maven Central yet" notes in the docs. Rust still waits for `cargo login`.

## 2026-12-25 · Node.js and Python 1.0.0 are the defaults (user) · home
- **Node.js 1.0.0** is `latest` on npm and JSR. **Python 1.0.0**: tag `python-v1.0.0`; docs and examples use port 8972.
- **Check:** 162 Python tests on the Rust engine; the built wheel and npm's default both read and write on a published 0.5.0 server; docs build passes.
- **Docs:** the Node.js page, the Node.js, Bun and Deno landing pages and the home page describe client 1.0.0; 0.5 (embedded, server from npm) keeps its own section and `@0.5`. The quick start ran in Node.js, Bun and Deno against a 0.5.0 server.
- **Gap:** the 1.0 Node.js client sends no heartbeat over gRPC, so the 0.5 dashboard does not show it as online.
- **Go v1.0.0:** commit 7d97cda in `ssdiskdb-go`, tagged after that repository's CI passed; `go get` gives it by default. Docs updated (Go 1.23, gRPC, port 8972).
- **Go against npm's 0.5.0 server:** all integration tests pass except `rateLimit`, which that server does not have.
- **Gap:** the newest 0.x server on npm is 0.5.0; the source is 0.5.1, which has `rateLimit`. Publishing 0.5.1 (with a `--tag`, not as `latest`) would fix that.
- **Next:** Rust and Java as below.

## 2026-12-25 · SDKs published (user) · home
- **Asked for by the user.** Published and installed from the registry: Python `1.0.0rc1` (tag `python-v1.0.0rc1`), Go `v1.0.0-rc.1` (repository `ssdiskdb-go`), Node.js `1.0.0-rc.1` on npm (`next`) and JSR.
- **Node.js 1.0.0** is to be the default on npm and JSR (user's decision). It is a client only, so the site's `install.sh`/`install.ps1` and all 0.5 docs now install `@0.5`; they must be live before it is published.
- **Left:** Rust (crates.io login) and Java (Maven namespace, signing and upload setup). `legacy/node-0.x` releases must be published with `--tag`, or npm's default goes back to 0.x; `release.yml` does not do that yet.
- **Seen:** the 0.x test "a field added to an expiring hash or sorted set expires with it" failed once in CI (Linux, Node 22) and passed on every other run; cause unknown.

## 2026-12-25 · Docs for 1.0 (user) · home
- **Added:** `docs/content/architecture/ssdiskdb-1-0.md` and `benchmarks.md` (from `results-phase-18-ab.md` and `results.md`; 14.10 replaces the numbers with `results-2.json`), a 1.0 section on the home page, `cli.md` and the README. The 1.0 install and upgrade guides are listed now, marked as a preview.
- **Published today:** npm 0.5.0, PyPI 0.1.0, Go v0.1.0; no Rust crate, no Java package. The docs in `main` describe the 1.0 clients (`ssdiskdb://` is gRPC on 8972), so the site has an announcement bar and notes on the SDK pages. **Remove them at the release (14.7).**
- **Check:** `cd docs && npm run build`: no broken links, 265 pages, 0 errors; looked at in Chromium, wide and narrow.
- **Commit and push:** asked for by the user. The site itself is published by hand (Actions, Deploy docs).

## 2026-12-25 · Steps 14.16, 14.17, 14.18: `ssdiskdb setup`, `doctor`, `dashboard` · home
- **Added:** `cli/cmd/ssdiskdb/{setup,doctor,dashboard}.go`, `setup_test.go`, `cli/test-setup.sh`, a Playwright suite; `saveAdmin` in `accounts.go` is shared with `credentials`; `chooseContext` lets `dashboard` open its own tunnel, and `doctor` works with an API key.
- **Check:** `go test ./...` ok; `cli/test-setup.sh` 19/19; `cli/test-context.sh --docker` 41 passed over real SSH and containers. Its `docker: dashboard` failed there because Docker Desktop's VM cannot reach ports published on Windows; it passes run on Windows itself, and the script now skips it where the port cannot be reached.
- **Not checked:** the browser actually opening (`--no-browser` was used); macOS; an engine with TLS (only unit tests).
- **Measured** (release engine, loopback, Go and Node clients): Go gRPC connect + `GET` 1.72 ms, HTTP 0.54 ms; Node gRPC 10.81 ms, HTTP 1.60 ms; 100 `GET`s 44.7 ms against one `MGET` of 100 1.00 ms; CLI `version` 29 ms, `get` 40 ms.

## 2026-12-25 · Steps 14.2, 14.12, 14.13, 14.15; parts of 14.1, 14.3, 14.4, 14.14; admin token fix · home
- **Decided (user):** the four recommendations of `docs/superpowers/plans/2026-12-24-install-and-cli.md`.
- **CLI:** `cli/internal/contexts`, `context.go`, `keys.go` (`context`, `get`, `set`, `del`, `--context`); the CLI now uses `go-sdk/` for connection addresses. `--ssh` runs the same command on the server, so commands that use local files or keys (`backup <file>`, `restore`, `backups connect`, any `--…-file`) are refused there. `self update` keeps a CLI-only install CLI-only.
- **Install:** `deploy/bundle.sh`, `deploy/install/install.sh`, `install.ps1` and their tests, `.github/workflows/bundles.yml` (not run yet); `release.yml` now runs for `v0.*` tags only. `docs/static/` still has the 0.5 installers.
- **Engine:** `127.0.0.1` by default; the image sets `SSDISKDB_HOST=0.0.0.0` and the Compose file publishes on `127.0.0.1` (`SSDISKDB_BIND`). `admin.token` is written to a temporary file and renamed; an empty one left by a killed engine is replaced.
- **Check:** `cli/test-context.sh` 20/20 on Windows, 35/35 with `--docker` (real SSH, sudo, containers). `test-install.sh` 27/27 on Ubuntu 24.04, Debian 12 and Fedora, 17/17 on Alpine; `test-install.ps1` 16/16. shellcheck and actionlint clean. Playwright: api and dashboard 79 passed, 1 skipped; the four `cli:` suites passed. Docs build passes. `folder_of_0_5_opens_with_the_defaults` failed often on Windows, only while deleting its folder: `whoami` and `icacls`, started by the token tests, inherit LevelDB's `LOG` file. The cleanup now waits for them.
- **Not checked:** the Docker image was not rebuilt with the new default; `install.sh --service` was not run under systemd; macOS.
- **Notes for next session:** push, then run `bundles.yml` by hand (Actions, Bundles, Run workflow). Whoever runs the preview image from the old Compose file: 8971 and 8972 are now open to this computer only.

## 2026-12-24 · Step 14.0: Performance parity follow-up · home
- **Result:** no engine change was needed. All 36 comparisons with Node 0.5 are above 1.0x in each of three runs; the seven rows of 6.20 are now 1.05x (reconnect `GET`, mostly client time) to 2.00x (TTL `SET`), scan page 1.45x.
- **Changed:** `benchmarks/parity.cjs`, `parity.py`, `parity_report.py`, `results-parity.json` (new), `results.md` (6.20 ratios kept as a column, its data stays in `results.json`), `process_sample.py` (several processes), `run.py` (`--cache 0` was not passed, so "cache off" would have used the new default cache; same LevelDB sizes as Node; waits for the admin token), `ab/run.py` (same wait), `results-phase-18-ab.md` (same-rate p99 again), `playwright/tests/dashboard/performance-under-load.spec.ts` (new).
- **Check:** `python benchmarks/parity.py` 36/36. Conformance 18/18 on the release build. `cargo test -p ssdb-storage` 28 + 2 crash tests. `npx playwright test --project=api --project=dashboard`: 79 passed, 1 skipped (known `fixme`), dashboard interval metrics under load included. `cargo test --workspace` was not run again: no engine code changed.
- **Same rate, before and after Phase 18:** p99 is lower for `MGET`, `GET` and `SET`; the mix is about equal (0.85 → 0.93 ms).
- **Notes for next session:** next is 14.1. Java suites need Java 25, see the machine notes.

## 2026-12-24 · Docker preview rebuilt and pushed (no step) · office
- **Changed:** `manoj20002/ssdiskdb:1.0.0-dev` on Docker Hub, built from `20ccaff` (linux/amd64), digest `sha256:25618485158e853c35a4b776756f7f9332cf4c46e3e86516c3bd0555fdae51af`; STATUS.md. No code changed.
- **Check:** `python docker/test_image.py ssdiskdb:preview-20ccaff`: 17/17, before the push; the digest on Docker Hub matches the tested image.
- **Notes for next session:** next is 14.0. The first build stopped when Docker lost its connection with about 1 GB of RAM free; it passed after a restart with `--build-arg CARGO_BUILD_JOBS=2`. 14.5 stays open.

## 2026-12-24 · Step 18.4 ticked; Playwright specs for 18.10 and 13.7 · office
- **Decision (user):** "p99 no worse than the baseline" is read at the same request rate. Known slower result: Redis `MGET` p99 with 64 connections sending as fast as they can, 12.8 → 39.6 ms at 2.2x the throughput. The same-rate test ran on the build before `pread` and Bloom filters; 14.0 measures again.
- **Changed:** `playwright/tests/dashboard/reads-from-ram.spec.ts` and `https.spec.ts` (new), `playwright/lib/stack.ts` (`startDashboard`), `lib/env.ts`, `global-setup.ts`; totals in STATUS.md corrected (they were 5 to 6 steps behind).
- **Check:** `npx playwright test --project=api --project=dashboard` with 4 workers: 78 passed, 1 skipped (known `fixme`); `tsc --noEmit` clean. Engine tests and conformance were not run again: no engine code changed since they passed on `622820b` / `20ccaff`.
- **Notes for next session:** next is 14.0. The Docker preview still has to be rebuilt and pushed. 18.12–18.13 stay after 1.0.

## 2026-12-24 · Steps 18.5 and 18.11 · home
- **Changed:** `benchmarks/results-perf.md`, `benchmarks/results-perf-after.json` (new), `dashboard/web/src/pages/Servers.test.tsx` (the test failed on GitHub when the table refreshed before it looked).
- **Check:** before/after: async 1.2–4.3x; `sync` Redis `SET` with 64 connections 561 → 18,349/s. `cargo test --workspace --locked` passes (concurrency and crash recovery included). Conformance 18/18 on Windows. "Playwright (whole project)" passed on GitHub for `622820b`; api and dashboard projects 75 passed, 1 skipped here. Dashboard vitest 102 passed.
- **Not ticked:** 18.4, see Blockers in STATUS.md.
- **Not finished:** a local run of the remaining Playwright suites was stopped (the user moved to the office); GitHub ran them. The Docker preview image was not rebuilt.
- **Notes for next session:** `git pull` and `git submodule update --init` first.

## 2026-12-24 · Steps 18.9 and 18.10; code of 18.4 and 18.5; CI repairs · home
- **18.4/18.5 code:** LevelDB reads table files with `pread` (`ssdb-leveldb-sys::read_tables_with_pread`); the engine raises its open-file limit at the start. With data larger than RAM, `GET` with 64 connections went from 4,090 to 20,826/s; equal when data fits in RAM. Small calls stay in place. Not ticked: conformance has not run on this build.
- **18.9:** 1, about 3.6 and about 12 writes per fsync with 1, 8 and 64 connections: grouping works, no queue.
- **18.10:** Bloom filters 10 bits by default, `0` turns them off (it was refused before). Tests: `bloom_filters_are_on_unless_turned_off`, `folder_of_0_5_opens_with_the_defaults`. Settings table in `docs/content/architecture/performance.md`.
- **CI, "Playwright (whole project)" on `eaa2acd`, 4 failures:** the job never built `legacy/node-0.x`; the conformance runner then left its engine running, so two suites hung until their time limit; `cli/test-port.sh` and `test/cli/cli.sh` still expected no cache by default and readable API keys.
- **Check:** clippy clean; `cargo test --workspace --locked` passes on Windows; `ssdb-storage` tests pass on Linux too, with the new `table_files_are_not_memory_mapped`; `cli/test-port.sh` 0 failed; docs build. Not run yet: conformance and Playwright.
- **Notes for next session:** run the two parts of the before/after benchmark one after the other, never together.

## 2026-12-24 · Step 18.2: Release profile · home
- **Check:** CI on `eaa2acd`: the three engine jobs passed, release build included (Linux, macOS, Windows). Gain and decision: `benchmarks/results-perf-release-profile.md`.

## 2026-12-24 · Step 18.4 measured, not done · home
- **Changed:** `benchmarks/ab` (`-rate`, `-random`), `benchmarks/results-phase-18-ab.md`.
- **Result:** at the same request rate the new engine's p99 is lower on all four Redis workloads with 64 connections. On data larger than RAM every `GET` reads about 1 MiB from disk, and in-place reads were slower than the pool with 64 disk readers, so 18.4 and 18.5 stay open.
- **Reverted:** `MGET` without key locks, no gain.
- **Notes for next session:** compressible test values shrink 600 MB to 50 MB; use `-random` for disk tests.

## 2026-12-24 · CI repairs (no step) · home
- **Why:** seven CI jobs failed on `main`, on `ccec493` as well as after the merge.
- **Fixed:** `node-sdk/scripts/test-runtimes.mjs` took the first log line for the start line; lint findings in `dashboard/internal/server/tracing_test.go`; the 0.x package's embedded dashboard was out of date; four Python tests of 1.0 features ran against the 0.x server; the Playwright job never built `node-sdk/dist`.
- **Check:** each one here: test-runtimes on Node, Bun and Deno; golangci-lint has only line-ending findings on Windows; `embed-dashboard-ui.cjs --check`; pytest 154 passed, 8 skipped with the 0.x server and 162 passed with the engine; Playwright api and dashboard in a Linux container 75 passed, 1 skipped; `legacy/node-0.x` 287 and `node-sdk` 18 tests passed.

## 2026-12-24 · Steps 18.6, 18.7, 18.8 · home
- **Changed:** `benchmarks/results-phase-18-ab.md` (new); the code is in `f4ab507`.
- **Check:** 18.6 `type` on 100,000 fields 0.08 ms, the same as on 10. 18.7 `expire`/`persist`/`del` 10–18x faster, peak heap at most 336 KiB instead of about 19 MiB. 18.8 with 64 connections: gRPC 1.1–1.5x, Redis 2.5–5.2x; `sync` writes over Redis 596 → 16,911/s. Cache, metrics and stale-read tests pass.
- **Not ticked:** 18.4, because p99 of Redis `MGET` with 64 connections rose from 14.6 to 37.5 ms. 18.9: throughput shows that writers now share an fsync, but writes per fsync are not counted yet. 18.2 waits for CI.

## 2026-12-24 · Steps 18.3 and 13.7, code of 18.4–18.10, Docker preview · home
- **Merge:** the office and home PCs both did 13.6 and 18.1. The office versions of tracing, the API key registry and `benchmarks/load/` are kept; home's are in commit `17866a6` only. Home's load generator, which compares builds side by side in turns, is now `benchmarks/ab/`.
- **18.3:** the office registry in `auth.rs`, plus tests that a blocked, reissued or removed key is refused on the next request over gRPC, HTTP and an open Redis connection (`grpc.rs`, `playwright/tests/api/key-changes.spec.ts`). A known ID with a wrong key gets 403 over HTTP; 401 is for a missing key.
- **13.7:** `dashboard/internal/server/selfsigned.go`, `--tls-self-signed` / `SSDISKDB_DASHBOARD_TLS_SELF_SIGNED`; warnings in the engine, the dashboard and `components/Unencrypted.tsx`.
- **Written and tested, not measured, so not ticked:** 18.4/18.5 small storage calls run in place, at most half of the threads (`asyncs.rs`); 18.6/18.7 whole-key operations read in pages (`core.rs`); 18.8 value cache in up to 16 parts (`cache.rs`), metrics in 16 parts (`metrics.rs`), Redis commands wait only for the same keys (`resp/gate.rs`), `TCP_NODELAY` on every listener; 18.10 `--memory`, `--write-buffer-size`, value cache on by default inside a budget of an eighth of the RAM, 16 to 256 MiB (`memory.rs`). Bloom filters are still off.
- **Dashboard:** "Cache hit rate" is now "Reads from RAM", with the memory used and its limit.
- **Fixed on the way:** the engine logged a TRACE line per connection since 13.6, and colors into files; the conformance runner accepted a link to the wrong Node client; a start-up stack overflow on Windows from the split metrics.
- **Docker:** `docker/` (Dockerfile, entrypoint, compose, `test_image.py`, `sdk-check/`). `python docker/test_image.py <image>`: 17/17. Pushed as `manoj20002/ssdiskdb:1.0.0-dev`; the log and health check fixes above came after that push.
- **Check:** engine `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace --locked` **192 passed**; dashboard `go test ./...` and vitest **102 passed**; CLI `go test ./...`; Playwright api and dashboard **75 passed, 1 skipped**; conformance **18/18** suites (Java with JDK 25 and Maven 3.9.9); `tests-https/resp/admin.py` passed.
- **Notes for next session:** building the image next to the tests used up 16 GB of RAM; do one at a time (`--build-arg CARGO_BUILD_JOBS=2`). The Python engine scripts need free ports: set `SSDISKDB_GRPC_PORT=0 SSDISKDB_ADMIN_PORT=0`, and `NODE_PATH=test/node/node_modules` for the Redis one.

## 2026-12-23 · Phase 18 local check order · office
- **User decision:** continue 18.3–18.11 locally in order while 18.2 awaits cross-platform CI after the user's commit and push. Steps 18.12–18.13 remain after 1.0. No step ticked by this order change.

## 2026-12-23 · Step 18.2 Release profile (pending CI) · office
- **Experiment:** built the unchanged engine with `CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1 cargo build --release --locked -p ssdb-server`; unwind behavior preserved. Cold Windows build 6m40s vs 4m53s default, executable 19,601,920 vs 27,393,536 bytes. The candidate measured the identical network matrix three times (180 checked samples). Geometric mean throughput ratio 0.961x overall, 1.024x gRPC and 0.901x RESP; 14 gains and 7 losses outside baseline ranges, 39 overlapping. Several RESP workloads and gRPC mixed/MGET tails regressed. The default release profile was retained and the exact baseline binary restored.
- **Changed:** `benchmarks/results-perf-release-profile.json`, `benchmarks/results-perf-release-profile.md`, `benchmarks/results-perf.md` (comparison link), benchmark runner/report helpers, `.github/workflows/ci.yml` (release build on the existing Linux/macOS/Windows engine matrix, timeout 45 minutes). No `Cargo.toml` profile change.
- **Check:** Windows release candidate and baseline builds passed; candidate benchmark **180/180** rows checked; engine `cargo fmt --all --check` and `cargo clippy --workspace --all-targets --locked -- -D warnings` passed. Local decision is complete. CI release builds on all three operating systems have not run on this change yet, so 18.2 remains unticked.
- **Blocker:** user confirmed to keep the CI gate, commit and push their revision before proceeding. After the three engine CI jobs with the release build pass, tick 18.2 and continue **18.3 API key checks in memory**. Do not start subsequent performance steps until that check passes.

## 2026-12-23 · Step 18.1 Baseline · office
- **Changed:** `benchmarks/load/` (compiled Go SDK/gRPC and go-redis/RESP2 driver, runner, comparison script and usage), `engine/crates/ssdb-core/examples/perf_layers.rs`, `benchmarks/results-perf.json`, `benchmarks/results-perf.md`, `benchmarks/.gitignore`. Tests use fresh temporary LevelDB folders and a copy of the configuration fixture migrated to v2. The driver checks every reply and final writes, warms up each persistent connection, measures a timed window and captures latency, throughput, CPU, RSS, I/O and cache metrics. No engine optimization in this step.
- **Check:** `cargo build --release --locked -p ssdb-server` (cold 4m53s); `cargo build --release --locked -p ssdb-core --example perf_layers`; benchmark `go vet ./...` and `go build`; `python -B benchmarks/load/run.py --duration 1500ms --layer-count 10000` (resumed third run after a Windows checkpoint write error). **180/180 network and 36/36 layer measurements**, three runs per case, replies and final values validated. Reports include hardware, method, binary hash, medians, observed ranges and variability. Async hot GET at 64 clients: gRPC median 468 req/s (464–471), RESP 11,475 req/s (8,039–12,001). Direct hot LevelDB GET median p50 0.60 µs, AsyncStorage 14.50 µs, Core 16.40 µs; sync writes about 3 ms per call. Some ranges are broad, so future gains must exceed the observed spread.
- **Notes for next session:** next **18.2 Release profile**, then 18.3–18.11. The user confirmed 18.12–18.13 remain after 1.0. The current engine CI matrix builds debug on all three OSes; 18.2 requires a release build check. Keep the release baseline binary or reproduce it on this same machine. Run the baseline with tracing off. The 0.5 record format is unchanged.

## 2026-12-23 · Step 13.6 Tracing · office
- **Design:** opt-in OTLP/gRPC traces for the Rust engine and Go dashboard, exported in batches to `OTEL_EXPORTER_OTLP_ENDPOINT` or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`. W3C trace context connects dashboard HTTP and local admin gRPC spans to the engine. HTTP route templates, known RPC names and status codes are collected. Request payloads, raw URLs, credentials, database keys/values and gRPC error messages are omitted. Engine HTTP/gRPC request spans end when the response is created; dashboard gRPC client spans cover streamed calls until completion. Exporters flush on graceful shutdown.
- **Changed:** `engine/crates/ssdb-server/src/request_tracing.rs` (new), `main.rs`, `lib.rs`, `http.rs`, `resp.rs`, server `Cargo.toml` and `engine/Cargo.lock`; `dashboard/internal/server/tracing.go` and `dashboard/internal/engine/tracing.go` (new), `dashboard/internal/engine/client.go`, `dashboard/cmd/ssdiskdb-dashboard/main.go`, `dashboard/go.mod` and `go.sum`; `docs/content/architecture/monitoring.mdx`. Test: `dashboard/internal/server/tracing_test.go` uses a loopback OTLP collector, optionally the real Rust engine, and checks span linkage and secret exclusion; `playwright/tests/suites/dashboard-cli.spec.ts` runs that end-to-end test.
- **Check:** engine `cargo test --workspace`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --all --check`, `cargo build -p ssdb-server` all passed (existing live S3 test ignored). Dashboard `go vet ./...`, `go test ./...`, and `SSDB_TRACE_ENGINE=<fresh binary> go test ./internal/server -run ^TestOTLPTracing$ -count=1 -v` passed. Legacy Node `npm test` **287 passed**, Node 1.0 `npm run build` + `npm test` **18 passed**. Playwright typecheck, OTLP tracing suite **1 passed**, API project **44 passed**. Conformance `node conformance/run.mjs --rust`, selecting Node, Python (both transports), Go (both transports), Bun and Deno plus shared suites, **14/14 PASS**. Docs `npm run build` passed (SEO audit 0 errors, 4 existing warnings).
- **Notes for next session:** Phase 13 complete. Next **18.1 Baseline**, then 18.2–18.11 before Phase 14. Run benchmarks with tracing disabled by default. Initial broader regression checks exposed stale ignored Node/Bun package links, Node 1.0 build output and missing Python gRPC dependencies; refreshed these locally and the reruns passed. Rust SDK/Java conformance and browser UI tests were not run in this step.

## 2026-12-23 · Step 13.5 Audit page · office
- **Design:** `docs/superpowers/specs/2026-12-23-audit-page.md`. `GET /api/audit` (admin only, served from the dashboard's own database, also when connected to a remote server): newest first, keyset paging (`before`, `next`), filters `actor` (exact) and `action` (prefix), `limit` 1–500. No schema change.
- **Changed:** `dashboard/internal/server/audit.go` (new), `roles.go` (rule and dispatch before the remote check); UI `web/src/api.ts` (`AuditEntry`, `api.audit`), `pages/Audit.tsx` (new: table, filter, Refresh, Show older, `describeAction`), `screens/Shell.tsx` ("Audit log" in Server, admins only), `components/Icon.tsx` (audit icon). Docs: `developer-tools/dashboard.mdx` (#audit, Limitations), `security/index.md` (FAQ now says yes for the dashboard), `security/authentication.mdx`, `reference.md` (`GET /api/audit`).
- **Tests:** Go `TestLocalSignInLifecycle` (+audit: change listed, filter, paging, 400s, 401), `TestRoleMatrix` (`GET/audit`), contract spec `GET /api/audit` with `testdata/ui-routes.json` regenerated (`node dashboard/scripts/extract-routes.mjs`, which also picked up routes the earlier manifest had missed); vitest `pages/Audit.test.tsx` (3). Playwright: Audit log in `lib/dashboard.ts` pages (opens, menu) and the flow "Audit log: a change made in the dashboard is listed".
- **Check:** dashboard `go vet` + `go test ./...` ok; vitest **100 passed, 7 skipped**; Playwright api + dashboard **71 passed, 1 skipped (fixme)**; docs build + seo-audit 0 errors (4 older warnings). No engine change, so no conformance run.
- **Notes for next session:** next **13.6 Tracing** (OpenTelemetry for engine and dashboard). New crates or Go modules need downloads: ask the user first (offline module cache only so far).

## 2026-12-23 · Step 13.4 Per-key request limits · office
- **Design:** `docs/superpowers/specs/2026-12-23-per-key-limits.md`. A `rate` field in the key's scopes (`{"limit":100,"period":1000,"burst":200}`). The GCRA arithmetic of `rateLimit` moved into a pure `ssdb_core::rate_limit::gcra_step`, used unchanged by `rateLimit` and by an in-memory per-server-ID limiter in the auth store (no storage write per request; a restart starts limits afresh). `authorize` counts one request and marks the caller throttled; `authenticate` (HTTP handshake, heartbeat) does not. Refusal: `CoreError::Limited` (`RateLimitError`): HTTP 429, gRPC `RESOURCE_EXHAUSTED`, Redis `-ERR the request limit of this API key is reached: retry in <ms> ms`.
- **Changed:** `ssdb-core/src/rate_limit.rs` (`GcraStep`, `gcra_step`), `core.rs` (`Limited`); server `access.rs` (`Rate`, parse/store, `Caller::throttled`, `check_rate`), `auth.rs` (limiter in `authorize`, `lookup`), `grpc.rs` (refused in `authorize`), `rest.rs`, `rpc.rs`, `http.rs` (handshake/heartbeat use `known`, not counted), `resp.rs` (throttled on the connection, checked at the gate; `AUTH` counts), `errors.rs`. Dashboard `web/src/api.ts`, `pages/Servers.tsx` (request limit per second/minute/hour in the Access dialog and column). CLI `server scopes --rate 100/1s [--burst n]`. Docs: `security/authentication.mdx` (Request limits per key), `developer-tools/cli.md`, `developer-tools/dashboard.mdx`, `reference.md`; `conformance/errors.md` (RateLimitError).
- **Tests:** `access::tests` (rate), `auth::tests::request_limits_count_each_authorized_request`, `rpc::tests` (throttled caller), `Servers.test.tsx` (limit), CLI `TestServerScopes` (--rate/--burst, bad values), `cli/test-accounts.sh` (+6: 429 on a real engine, removal at once), `playwright/tests/api/scopes.spec.ts` (HTTP 429, Redis error after AUTH + 2 commands).
- **Check:** `cargo test --workspace` 0 failed (incl. `rateLimit` tests after the refactor), clippy `-D warnings` 0, fmt ok; dashboard `go vet` + `go test` ok, vitest **97 passed, 7 skipped**; CLI `go vet` + `go test` ok, `cli/test-accounts.sh` **55 passed**; Playwright api + dashboard **69 passed, 1 skipped (fixme)**; conformance 12 suites **12/12 PASS**; docs build + seo-audit 0 errors (4 older warnings).
- **Notes for next session:** next **13.5 Audit page** (dashboard UI for `audit_log`, which the dashboard already writes before every non-GET request). Phase 15 (cluster) will need a shared or per-node budget for these limits.

## 2026-12-23 · Step 13.3 Encrypted secrets · office
- **Design:** `docs/superpowers/specs/2026-12-23-encrypted-secrets.md`. The only secrets the engine stores are the object storage `secretAccessKey` and `sessionToken` (backup manager settings in `ssdiskdb-config.sqlite`). On schema v2 they are sealed with AES-256-GCM (`enc:v1:` + base64 nonce‖ciphertext, field name as associated data) using a key file: `ssdiskdb-secrets.key` in the data folder (64 hex, 0600, created at first start) or `--secrets-key-file` / `SSDISKDB_SECRETS_KEY_FILE`. Schema v1 (0.5) files stay plaintext; `migrate-config up` seals, `down` opens (same key file required).
- **Changed:** `ssdb-core/src/secrets.rs` (new: `SecretBox`, seal/open, fields), `backup_manager.rs` (`Manager::with_secrets`: seals plaintext at start and on connect, opens in memory for the S3 client, clear error without a key; `seal_stored`/`open_stored`), `lib.rs`. Server: `lib.rs` (key loaded when the auth store is v2), `admin_backup.rs`, `config.rs` (`secrets_key_file`), `auth.rs` (`migrate_with`, `Migration.secrets_changed`), `main.rs` (`--secrets-key-file`). Docs: `guides/backup-to-s3.mdx` (How the keys are kept), `developer-tools/cli.md` (option), `security/authentication.mdx` (migration notes; the `pre-v2.bak` copy still holds plaintext).
- **Tests:** `secrets::tests`, `backup_manager_seals_the_storage_secret`, `auth::tests::migrate_seals_and_opens_the_storage_secret`; `cli/test-backups.sh` checks the secret is in neither the SQLite file nor its WAL after `backups connect`, and that the key file exists. New Playwright suite "cli: accounts and backups scripts" (`tests/suites/dashboard-cli.spec.ts`) runs `cli/test-accounts.sh` and `cli/test-backups.sh` in CI (they ran only by hand before).
- **Check:** `cargo test --workspace` 0 failed, clippy `-D warnings` 0, fmt ok; `cli/test-backups.sh` **36 passed** (real engine + S3 fixture); the new suite passes through Playwright; Playwright api + dashboard **68 passed, 1 skipped (fixme)**; conformance 12 suites **12/12 PASS**; docs build + seo-audit 0 errors (4 older warnings).
- **Notes for next session:** next **13.4 Per-key request limits** using the engine's GCRA (`rate_limit.rs`). The scopes JSON (13.2) is the natural place for a per-key limit field (unknown fields are refused today, so add it explicitly, with dashboard, CLI and docs).

## 2026-12-23 · Step 13.2 Scopes · office
- **Design:** `docs/superpowers/specs/2026-12-23-scopes.md`. Per-key scopes as JSON in `servers.scopes` (schema v2): permissions `read` (catalog `read_only` operations), `write`, `publish`, `subscribe`, and Redis-glob key patterns over the names the app sees (queue, stream and lock names count). A key limited by patterns cannot list, flush or read stats of the whole namespace. Refusals: new `CoreError::Forbidden` (`PermissionError`, `NOPERM …`): HTTP 403, gRPC `PERMISSION_DENIED`, Redis `-NOPERM`; nothing written.
- **Changed:** engine `ssdb-server/src/access.rs` (new: `Rules`, `Caller`), `auth.rs` (`authorize` returns the scopes in the key query; `scopes` column, added to 13.1 v2 files at start, by `migrate-config up`, dropped by `down`; `upsert_server_with` with `scopes_json` and `keep_key`), `rpc.rs` (`call` takes a `&Caller`: permission per operation, keys through `Scope::for_caller`), `scope.rs`, `grpc.rs` (typed methods, Call, Publish/Request/Subscribe, StreamScan), `http.rs`, `rest.rs` (incl. `/v1/publish`, `/v1/request`, `/v1/subscribe`), `resp.rs` (rules on the connection, refreshed every command; gate: read-only command list, whole-namespace commands, pub/sub; `NOPERM` code; WATCH), `resp/data_commands.rs` (`scoped()`, COPY), `admin.rs`, `errors.rs`, `ssdb-core/src/core.rs` (`Forbidden`). `proto/ssdiskdb/v1/admin.proto`: `Server.scopes_json`, `UpsertServerRequest.scopes_json` (optional) + `keep_key`; no new RPC. Go bindings regenerated for dashboard and CLI with protoc 36.2 (vendored by the engine build) and protoc-gen-go v1.36.6 built offline from the module cache; `admin_grpc.pb.go` unchanged except the copied route comment. Dashboard: `internal/server/accounts.go` (`POST /api/servers/scopes`, scopes on create and in the list), `roles.go`, `web/src/api.ts`, `web/src/pages/Servers.tsx` (Access column and dialog). CLI: `server scopes <address> --permissions … --keys … | --full`, scopes in `server list`. Docs: `security/authentication.mdx` (Scopes), `developer-tools/cli.md`, `developer-tools/dashboard.mdx`, `reference.md`; `conformance/errors.md` (PermissionError, NOPERM).
- **Tests:** `access::tests`, `rpc::tests::scopes_limit_operations_and_keys`, `auth::tests::scopes_are_stored_and_returned`; dashboard contract and role matrix; `Servers.test.tsx` (dialog); CLI `TestServerScopes`, `cli/test-accounts.sh` (+8 checks, real engine); `playwright/tests/api/scopes.spec.ts` (HTTP and RESP, new scopes reach an open connection).
- **Check:** `cargo test --workspace` 0 failed, clippy `-D warnings` 0, fmt ok; dashboard `go vet` + `go test ./...` ok, vitest **96 passed, 7 skipped**; CLI `go vet` + `go test ./...` ok, `cli/test-accounts.sh` **49 passed**; Playwright api + dashboard **68 passed, 1 skipped (fixme)**; conformance 12 suites **12/12 PASS**; docs build + seo-audit 0 errors (4 older warnings).
- **Notes for next session:** next **13.3 Encrypted secrets** (S3 secret and similar values encrypted with a key file). 13.4 per-key limits can add a field to the same scopes JSON (unknown fields are refused today, so add it on purpose). SDKs map HTTP 403 to an authentication error: a scope refusal on `/api/rpc` reads `RPC Error: NOPERM …`.

## 2026-12-23 · Step 13.1 Hashed API keys · office
- **Design:** `docs/superpowers/specs/2026-12-23-hashed-api-keys.md`. Engine SQLite schema v2: `servers` gains `key_hash` (`sha256$<salt>$<digest>`) and `key_hint` (last 4 characters); `api_key` is kept and left empty. New folders start at v2; existing v1 files keep working (start-up warning) until `ssdiskdb-server migrate-config up`; `down` goes back to v1 with new keys (a hash cannot be reversed). A key is shown once (create, reissue); listings show `••••` + hint. No proto change.
- **Changed:** `engine/crates/ssdb-server/src/auth.rs` (v1/v2 store, hashing, `migrate`, tests), `main.rs` (`migrate-config up|down --path <folder> [--yes]`: explains without `--yes`, refuses while a server runs on the folder, keeps `ssdiskdb-config.sqlite.pre-v2.bak` / `.pre-v1.bak`). Dashboard: `internal/server/accounts.go` (`POST /api/servers` with a generated key answers `{apiKey}` to an admin), `internal/store/import.go` (first-start import reads schema 1 or 2), `web/src/api.ts`, `web/src/pages/Servers.tsx` (new or reissued key shown once; a masked key never goes into a connection URI). CLI: `cmd/ssdiskdb/accounts.go` (masked keys printed as is, "only a hash" note), `test-accounts.sh`. Docs: `security/authentication.mdx` (How API keys are stored), `security/index.md`.
- **Tests:** engine `auth::tests` (`corpus_auth` now refuses v3, `new_folders_store_only_hashes`, `migrate_up_then_down`); dashboard `TestImportSchemaTwo`, `Servers.test.tsx`; CLI `TestServerListWithHashedKeys`; `playwright/tests/api/hashed-keys.spec.ts` (key shown once, listed masked, works; reissue replaces it).
- **Check:** `cargo test --workspace` 0 failed, clippy `-D warnings` 0, fmt ok; `migrate-config` up/again/down on a corpus copy as designed; dashboard `go vet` + `go test ./...` ok, vitest **95 passed, 7 skipped** (the 12.9 entry said 98; a recount of the same tests gives 94, plus 1 new); CLI `go test ./...` ok, `cli/test-accounts.sh` **41 passed** against a fresh engine; Playwright api + dashboard **67 passed, 1 skipped (fixme)**; conformance 12 suites **12/12 PASS** (v1 corpus folders); docs build + seo-audit 0 errors (4 older warnings).
- **Notes for next session:** next **13.2 Scopes** (per-key permissions and namespace rules). The new `key_hash`/`key_hint` columns are where per-key data lives; scopes can add columns the same way (schema v3 with its own `up`/`down`, or within v2 if added before release). `tests-python.py` / `tests-https.py` insert four values into `servers`, which still works on v2 (defaults), and those rows are hashed at the next start.

## 2026-12-23 · Step 12.7 Keyspace events · office
- **Design:** `docs/superpowers/specs/2026-12-22-keyspace-events.md`. Redis channels (`__keyspace@0__:<key>`, `__keyevent@0__:<event>`) and `notify-keyspace-events` flags; off by default; published inside the key's namespace; only when the command really wrote (task-local flag set by `commit_batch`, plus "0 changed" replies publish nothing).
- **Changed:** `ssdb-core/src/keyspace.rs` (new: flags, native op → event table, RESP command → event table, `notify_keyspace`, write tracking), `core.rs` (flags field; `expired` from the sweeper and lazy expiry), `cache.rs` (`commit_batch` marks writes), `dispatch.rs` (hook around every operation), `lib.rs`. Server: `resp.rs` (`command_with_events` wraps data commands, including inside `EXEC`), `resp/data_commands.rs` (`CONFIG SET notify-keyspace-events`; `CONFIG GET` now also answers `maxmemory`, `maxmemory-policy`, as the docs already said), `config.rs` + `lib.rs` (`--notify-keyspace-events` / `SSDISKDB_NOTIFY_KEYSPACE_EVENTS`). Docs: `protocols/resp.md` "Keyspace events" + CONFIG row, `features/publish-subscribe.mdx`, `developer-tools/cli.md` option row. Tests: `playwright/tests/api/keyspace-events.spec.ts`.
- **Check:** core `keyspace::` 3 passed; server `keyspace_events_use_redis_names` passed; `cargo test --workspace` 0 failed; clippy `-D warnings` 0, fmt ok. Playwright api + dashboard **50 passed, 1 fixme**. Conformance 12 suites **12/12 PASS**. Docs build + `seo-audit --strict` ok (4 older warnings).
- **Notes for next session:** next **12.8 Atomic MULTI/EXEC and WATCH**: today `EXEC` runs the queued commands one by one under the RESP gate (isolated, but a crash mid-way leaves part applied) and `WATCH` compares fingerprints; 12.8 makes it one batch. Not yet publishing events: `atomic`, `batch`, and the queue, lock and stream-group operations.

## 2026-12-23 · Step 12.8 Atomic MULTI/EXEC and WATCH · office
- **Design:** `docs/superpowers/specs/2026-12-22-atomic-exec.md`. EXEC runs the queued commands with their writes staged (task-local overlay in `AsyncStorage`; reads see it), then commits them as one storage batch: a crash leaves all or nothing. WATCH is checked before and again just before the commit, so a native (HTTP/gRPC) write during EXEC drops the whole transaction with nothing written.
- **Changed:** `ssdb-storage/src/asyncs.rs` (`staged`, `staging`; overlay for get, multi_get, iter with exact limits both ways), `lib.rs` (exports). Core: `exec.rs` (new: `run_staged`, `commit_staged`, `Staged`), `cache.rs` (`commit_batch` only stages inside a transaction; `cached_get` reads through), `keyspace.rs` (events held until commit), `dispatch.rs` (operation future boxed: nesting it in task-local scopes overflowed the stack), `lib.rs`. Server: `resp.rs` (EXEC staged + second WATCH check, `watch_broken`). Docs: `protocols/resp.md` transactions, `features/transactions.mdx`. Tests: `playwright/tests/api/resp-transactions.spec.ts`.
- **Check:** storage `staged_tests` 1 passed; core `exec::` 2 + `keyspace::` 3 passed; server `exec_runs_staged_and_watch_aborts` + `keyspace_events_use_redis_names` passed; `cargo test --workspace` 0 failed; clippy `-D warnings` 0, fmt ok. Playwright api + dashboard **52 passed, 1 fixme**. Conformance 12 suites **12/12 PASS**. Docs build + `seo-audit --strict` ok (4 older warnings).
- **Notes for next session:** next **12.9 SDKs and dashboard** (queue, topic, lock and pub/sub helpers in the Node, Python, Go and Rust SDKs; dashboard pages for Queues, Streams and Locks). Found, not changed: RESP `LPUSH` on a string key does not answer WRONGTYPE (types share names, as in 0.5).

## 2026-12-23 · Step 12.9 SDKs and dashboard · office
- **Design:** `docs/superpowers/specs/2026-12-23-sdk-helpers-dashboard.md`. Queue, topic, lock, leader-election and pub/sub helpers in the four first-party SDKs, as thin layers over the native operations (generic Call / `/api/rpc`), so they work on gRPC and HTTP with no proto change. Dashboard pages Queues, Streams and Locks on `POST /api/operations`.
- **Node** (`node-sdk/src/helpers.ts` new; `http-client.ts`, `grpc/client.ts`, `types.ts`, `index.ts`, `browser.ts`): `db.call`, `db.queue(n)` (`add`, `reserve`, `ack`, `fail`, ..., `process(fn, {concurrency})`), `db.topic(n)` (`publish`, `range`, `replay`, `group(g)`: `create`, `read`, `ack`, `pending`, `claimIdle`, `setPosition`, `consume(fn)`), `db.lock(n)`, `db.withLock(n, fn)`, `db.electLeader(g)`. `publish`/`subscribe`/`psubscribe`/`request` now work: gRPC Publish/Subscribe/Request, HTTP `/v1/publish`, `/v1/request`, `/v1/subscribe` (SSE read with fetch; no node:buffer, so the browser entry still loads). The private `request()`/`call()` were renamed `rpc()` to free the public names.
- **Python** (`helpers.py` new; `client.py`, `async_client.py`, `_grpc.py`, `_transport.py`, `__init__.py`): `queue`, `topic`, `lock`, `with_lock` (context manager), `elect_leader`, `publish`, `request`; workers run in threads. **Go** (`helpers.go`, `helpers_test.go` new): `Queue`, `Topic`, `Lock`, `WithLock`, `ElectLeader`, `Publish`, `Request`. **Rust** (`src/helpers.rs` new; `client.rs`, `grpc.rs`, `http.rs`, `lib.rs`, `Cargo.toml` tokio `rt`+`sync`): the same, async. Python, Go and Rust have no subscribe yet (Redis library on RESP meanwhile; said in the docs).
- **Engine:** `Core::record_names` (scan one prefix from the namespace on, with a limit) and four read-only operations: `queueNames`, `streamNames`, `lockNames` (`[{name, kind}]`), `xrevrange` (newest first, as RESP XREVRANGE). No storage prefix changes.
- **Dashboard:** `web/src/pages/Modules.tsx` (Queues: counts per state, jobs per state, pause/resume, retry/remove; Streams: groups with pending and lag, newest 20 entries; Locks: holders, fencing token, expiry), icons, Shell menu, styles. `internal/server/operations.json` gained the 1.0 stream, queue and lock operations: before, the Operations page listed them but `POST /api/operations` refused them as unknown.
- **Docs:** SDK sections (tabs) in `features/job-queues.mdx`, `locks.mdx`, `streams.mdx`; `publish-subscribe.mdx` (Node subscribe, Python/Go publish and request); the four SDK CHANGELOGs.
- **Tests:** `playwright/tests/api/node-sdk-helpers.spec.ts` (8, both transports), `playwright/tests/dashboard/modules.spec.ts` (3) and the three pages in `lib/dashboard.ts`; Python 4 integration tests; Go 4; Rust `helpers` inside `every_operation` (a separate test raced its flush); `record_names_list_one_namespace`; `Modules.test.tsx` (5).
- **Check:** node-sdk `npm test` 18 passed, `deno check` + JSR dry run ok; python-sdk pytest **162 passed** (engine via SSDISKDB_SERVER), mypy clean; go-sdk helper tests pass on grpc and http, `go vet` ok; rust-sdk integration passes on grpc and http, clippy `-D warnings` and unit tests ok; engine `cargo test --workspace` 0 failed, clippy 0, fmt ok; dashboard vitest 98 passed (7 skipped), `go vet` + `go test` ok; Playwright api + dashboard **66 passed, 1 skipped (fixme)**; conformance 12 suites **12/12 PASS**; docs build + `seo-audit --strict` ok (4 older warnings).
- **Notes for next session:** Phase 12 is done. Next **13.1 Hashed API keys** (read `phase-13-security.md`). Open: subscribe for the Python, Go and Rust SDKs; the dashboard Pub/Sub page still says remote HTTP/gRPC clients can't publish (not checked against the Rust engine).

## 2026-12-22 · Step 12.6 Locks and coordination (engine side) · office
- **Design:** `docs/superpowers/specs/2026-12-22-locks.md`. Leases (not Redlock: one server, Raft later); one `lk:<name>` record per lock, `le:<group>` per election (new prefixes) with holders and a fencing counter that never goes back; one holder model for locks, semaphores (`limit`) and read/write locks (`mode`).
- **Changed:** `ssdb-core/src/coord.rs` (new: acquire/renew/release, `lockValid` fencing check, info, leader elect/get/resign), `blocking.rs` (`WaitKey::Record`), `keys.rs` (`lk`, `le` side records, removed by a namespace flush), `lib.rs`. Server: `locks_api.rs` (new, 8 operations, category "Locks", blocking acquire ≤ 60 s woken by release or lease end), `added.rs`, `lib.rs`. Docs: `features/locks.mdx`; shorter SEO titles for `job-queues.mdx` and `locks.mdx`. Tests: `playwright/tests/api/locks-http.spec.ts`.
- **Check:** core `coord::` 3 passed (with flush test); server `locks_api` 2 passed (blocking acquire woke on release in < 2 s); `cargo test --workspace` 0 failed; clippy `-D warnings` 0, fmt ok. Playwright api + dashboard **49 passed, 1 fixme**. Conformance 12 suites **12/12 PASS**. Docs build + `seo-audit --strict` ok (4 older warnings).
- **Notes for next session:** next **12.7 Keyspace events**. SDK `withLock(name, fn)` with background renewal in 12.9.

## 2026-12-22 · Step 12.5 Job queues (engine side) · office
- **Design:** `docs/superpowers/specs/2026-12-22-job-queues.md`. Native API (BullMQ's library needs Lua, out of scope); pull with leases (visibility timeout); one `q:<name>` record per queue (new prefix), edited under the key lock; housekeeping on access, no background task.
- **Changed:** `ssdb-core/src/queue.rs` (new: add with delay, priority, attempts, fixed/exponential backoff, `jobId` dedupe, repeat by `every` or cron with `limit`; reserve with visibility timeout, ack with result, fail → retry or dead, extend, progress, get, list, counts, pause/resume, sliding-window rate limit, keep limits, retry, remove, delete, repeats), `ssdb-core/src/cron.rs` (new, five-field UTC cron), `blocking.rs` (`WaitKey::Queue`), `keys.rs` + `core.rs` (namespace flush also removes `q:` and `xg:` records; the `xg:` part fixes a 12.3 gap). Server: `queues_api.rs` (new, 17 operations, blocking `queueReserve` ≤ 60 s that also wakes when a delayed job comes due), `added.rs` (new: one dispatcher for the 1.0 additions, used by `rpc.rs`, `rest.rs`, `admin.rs`, `catalog.rs`), `streams_api.rs` (helpers shared). Docs: `features/job-queues.mdx`. Tests: `playwright/tests/api/queues-http.spec.ts`; `topics-http.spec.ts` replay test made deterministic (it used the test machine's clock, now the entry's own ID; it failed once).
- **Check:** core `cron::` + `queue::` 5 passed; server `queues_api` 2 + `streams_api` 2 passed; `cargo test --workspace` all passed; clippy `-D warnings` 0, fmt ok. Playwright api + dashboard **45 passed, 1 fixme**; topics + queues specs `--repeat-each=5` 40/40. Conformance 12 suites **12/12 PASS**. Docs site build ok.
- **Notes for next session:** next **12.6 Locks and coordination**; add its operations to `ssdb-server/src/added.rs` the same way. SDK `queue.process(fn, {concurrency})` in 12.9.

## 2026-12-22 · Plan change: Phase 18, performance fixes · home
- **Asked by the user:** add a phase for performance fixes and update the plan. No step was done and no code changed.
- **Changed:** `project-phases/phases/phase-18-performance.md` (new, 13 steps), STATUS.md, README.md (phase order), `phase-14-release.md` (14.0 is now the gate for Phase 18, 14.9 extends the 18.1 load generator), plan G.9, root README step counts.
- **Order (agreed by the user):** 12, 13, 18.1–18.11, 14; 18.12–18.13 after 1.0 because they change the data format. Totals: 157 steps to 1.0.0, 213 in all.
- **Check:** none run; the causes come from reading the code and the gains are estimates until 18.1.
- **Notes for next session:** next step is unchanged, **12.5 Job queues**.

## 2026-12-22 · Step 12.4 Event topics (engine side) + CI fixes · office
- **Design:** `docs/superpowers/specs/2026-12-22-event-topics.md`. A topic is a stream with consumer groups; 12.4 gives groups to the native API, the typed SDK helper (`topic().group().consume()`) moves to 12.9 with the other SDK helpers (agreed with the user).
- **No contract change:** the 95 frozen operations (`catalog.json`) are untouched; 14 new operations live in `ssdb-server/src/streams_api.rs` and `catalog::find_data()` finds both. Reached over HTTP RPC, REST `POST /v1/<op>`, gRPC `Call` and the dashboard (category "Streams"); no `data.proto` change, so no SDK regeneration.
- **Changed:** `ssdb-core/src/stream.rs` (`xlen`, `xdel`, `xtrim` with `StreamTrim::{MaxLen, MinId, MaxAge}`); server `streams_api.rs` (new: xlen, xdel, xtrim, xgroupCreate/Destroy/SetId/CreateConsumer/DelConsumer, xreadgroup with `block` ≤ 60 s on the 12.2 waiters, xack, xpending summary and range, xclaim, xautoclaim, xinfoGroups; examples), `catalog.rs`, `rpc.rs`, `rest.rs` (lookup and `GET /v1` listing), `admin.rs` (dashboard catalog and unscoped calls), `scope.rs` (`prefix()`), `lib.rs`. Docs: `features/streams.mdx` "Event topics over the native API". Tests: `playwright/tests/api/topics-http.spec.ts`.
- **CI fixes (from the user's pasted logs of run #163):** Python `test_transport_option` on Linux (`python-sdk/src/ssdiskdb/_grpc.py`: when a plain gRPC connect fails, probe the port; an HTTP answer gives the `transport="http"` hint); 0.x embedded dashboard regenerated (`legacy/node-0.x/dashboard/ui-assets.generated.ts`); docs blog example made order-independent (`blog/2026-12-14-atomic-transactions-compare-and-set.md`); macOS LaunchDaemon unhealthy: `config.toml` (Redis password) was root-owned 0600 so the service account could not read it, now handed to the service account, still 0600 (`cli/service/service_darwin.go`).
- **Check:** `cargo test -p ssdb-core --lib trim_tests` 1 passed; `cargo test -p ssdb-server --lib streams_api` 2 passed (lifecycle, BUSYGROUP/NOGROUP, namespace isolation, blocking read woken by xadd in < 2 s, block > 60 s and bad arguments refused); `cargo test --workspace` all passed, clippy `-D warnings` 0, fmt ok. Playwright `api` + `dashboard`: **41 passed, 1 fixme** (4 new topic tests over REST). Conformance 12 suites: **12/12 PASS**. Python SDK: mypy ok, pytest 154 passed. Docs `check-examples`: 42 runnable, 0 failed. Embedded dashboard `--check` ok. `GOOS=darwin go vet/build` ok for the service fix (macOS itself is checked by CI).
- **Notes for next session:** next **12.5 Job queues**. In CI run #163 the Engine jobs are green again after the fmt fix; Playwright api+dashboard passed on Linux.

## 2026-12-22 · Playwright: one test folder for the whole project (not a phase step) · office
- **Asked by the user:** check GitHub CI in Chrome; then a `playwright/` folder that tests everything (engine, SDKs, dashboard, CLI, conformance), a plan, tests updated with every code change, run in GitHub CI.
- **CI #146 (`6396817`) was red**, 6 jobs: Engine ×3 = `cargo fmt` (module order in `ssdb-core/src/lib.rs`, already fixed in the working tree); Dashboard UI = `legacy/node-0.x/dashboard/ui-assets.generated.ts` stale after `dashboard/web` changes (not regenerated: needs `npm run build:dashboard`); Python and Go clients = `test_transport_option` fails on Linux (gRPC to the HTTP port gives "cannot connect", without the `transport="http"` hint; Phase 11 code, not touched); Native services macOS = LaunchDaemon not healthy (not diagnosed).
- **Plan:** `docs/superpowers/plans/2026-12-22-playwright-e2e.md` (P1–P4 done, P5 more coverage, P6 docs site).
- **Added:** `playwright/` (config, global setup that starts the real engine + dashboard on free ports in a temp folder, `lib/`, `tests/api` 18 tests, `tests/dashboard` 20 tests, `tests/suites` 28 tests wrapping every existing suite, README); CI job `playwright` in `.github/workflows/ci.yml` (api+dashboard, then suites, reports uploaded); rule "tests follow code" in `CLAUDE.md`.
- **Fixed (found by the suites):** `cli/internal/migrate/source.go` command list was stale after 12.2/12.3 (XGROUP…): copied from the engine; its test's unsupported example moved XGROUP → FUNCTION. `go test ./internal/migrate/` ok.
- **Check:** `npx playwright test --project=api --project=dashboard`: **37 passed, 1 fixme** (≈15 s). Suites run locally was stopped by the OS for low memory during `engine: cargo test`; before that: cli go tests passed after the fix, `conformance: node` and `conformance: shared` fail (test/node connects with `ssdiskdb://` to the HTTP port; since 10.2 that means gRPC), embedded-dashboard check fails (above). Full suites run is left to CI.
- **Known bug recorded as `test.fixme`:** dashboard URI sign-in rejects `ssdiskdb+http://` (SDK form) and `ssdiskdb+grpc://` (offered by its own placeholder): `dashboard/internal/server/remote.go`.

## 2026-12-22 · Step 12.3 Stream consumer groups · office
- **Design:** `docs/superpowers/specs/2026-12-22-stream-groups.md`. New prefix only: all groups of a stream in one record `xg:<escaped name>`; the 0.5 stream record `x:<name>` is unchanged.
- **Changed:** `engine/crates/ssdb-core/src/stream_group.rs` (new: `xgroup_create/destroy/setid/createconsumer/delconsumer`, `xreadgroup`, `xack`, `xpending_summary`, `xpending`, `xclaim` with `ClaimOptions`, `xautoclaim`, `xinfo_groups`; every operation under the stream's key lock), `stream.rs` (ID helpers `pub(crate)`, `Id: Display`), `core.rs` (`del` of a stream drops its groups), `lib.rs`. Server: `resp/data_commands.rs` (XGROUP, XREADGROUP incl. BLOCK and NOACK, XACK, XPENDING both forms, XCLAIM, XAUTOCLAIM, XINFO GROUPS; nil fields for deleted pending entries; `MAXAGE <ms>` retention on XADD/XTRIM; commands list and arity), `resp.rs` (XREADGROUP BLOCK routed to the blocking loop; `NOGROUP`/`BUSYGROUP` sent as their own error codes, which Redis libraries match). Docs: `features/streams.mdx` consumer groups and retention section.
- **Check:** `cargo test -p ssdb-core --lib stream_group` 2 passed (create/BUSYGROUP/MKSTREAM rule, `>` reads split between consumers, pending summary and range, history re-read, XACK, NOGROUP, NOACK, XINFO, DELCONSUMER, DESTROY, groups survive trimming to empty and go with DEL; XCLAIM min-idle and delivery count, XAUTOCLAIM drops deleted entries and reports them, JUSTID keeps the count, paging cursor). RESP test `consumer_groups_over_resp`: MKSTREAM, `-BUSYGROUP …` and `-NOGROUP …` without `ERR`, `XREADGROUP … BLOCK 5000` woken by XADD, XPENDING summary bytes as Redis, XACK, XAUTOCLAIM, XCLAIM JUSTID, XINFO GROUPS, `XTRIM MAXAGE`, nil fields on history read of a trimmed entry, DEL removes groups. `cargo test --workspace` 148 passed, clippy 0, fmt ok. Conformance against the new debug build: **12/12 PASS** (python, python-shared, go, go-shared, rust, java; HTTP and gRPC each).
- **Notes for next session:** next **12.4 Event topics**: the SDK/gRPC/REST side of groups (`db.stream("orders").group("billing").consume(fn)`, auto-ack, replay from offset or time). Needs `data.proto` RPCs or catalog operations → regenerate every SDK copy (see memory/STATUS) and update all 5 SDKs; that overlaps 12.9 (SDK helpers): consider doing engine RPCs + REST in 12.4 and the SDK helpers in 12.9.

## 2026-12-22 · Step 12.2 Blocking operations · office
- **Design:** `docs/superpowers/specs/2026-12-22-blocking.md` (short: the commands existed on RESP but polled every 10 ms, and LMOVE/ZPOP were two non-atomic calls).
- **Changed:** `engine/crates/ssdb-core/src/blocking.rs` (new: waiter registry `wait_keys(&[WaitKey])` → `KeyWait` guard, `blocked_clients()`, atomic `Core::lmove` and `Core::zpop`), `cache.rs` (`commit_batch` wakes waiters whose list, zset or stream a `Put` touched; one atomic load when nobody waits), `core.rs` (field `waiters`), `list.rs` (`lmove_locked`), `lib.rs`. `ssdb-server/src/resp/data_commands.rs`: blocking loop registers its keys before the first try and waits for a wake or a 1 s recheck instead of sleeping 10 ms; `BLMOVE`/`BRPOPLPUSH`/`LMOVE`/`RPOPLPUSH` use `Core::lmove`, `BZPOPMIN/MAX` and `ZPOPMIN/MAX` use `Core::zpop`; `LMOVE` rejects sides other than LEFT/RIGHT (Redis behaviour). Tests in `resp.rs`.
- **Found on the way:** `zpop` first called `zscore` under the member lock, and `zscore` → `zget` takes the same (non-reentrant) lock: deadlock, caught by the concurrency test; it now reads the record directly.
- **Check:** `cargo test -p ssdb-core --lib blocking` 2 passed (a push wakes only waiters of that key, zset member writes wake zset waiters, guards unregister; 10 concurrent `zpop` tasks take 50 members exactly once; lmove incl. same list and missing source). RESP tests: two clients in `BLPOP jobs 0`, one `RPUSH` → exactly one gets it in < 500 ms, the second push reaches the other; a closed connection unregisters; `BLPOP … 0.05` → `*-1`; `BLMOVE` woken by `RPUSH` and the item lands in the destination; `BZPOPMIN` woken by `ZADD`; `XREAD BLOCK 5000 … $` woken by `XADD` in < 500 ms and `BLOCK 50` times out; `LMOVE` syntax error and empty source. `cargo test --workspace` 145 passed, clippy 0, fmt ok. Proto copies (no proto change): Python+Java `generate_proto.py --check`, Rust `ssdiskdb-codegen --check`, Node sync/embed `--check` (both packages) up to date. **Conformance** (engine debug build, `node conformance/run.mjs --rust`): python, python-shared, python-grpc, python-shared-grpc, go, go-shared, go-grpc, go-shared-grpc, rust, rust-grpc, java, java-grpc → **12/12 PASS** (Java with Maven 3.9.9 unpacked in the session scratchpad, `CONFORMANCE_MAVEN=…/mvn.cmd`; grpcio-tools in a scratchpad venv; nothing installed system-wide).
- **Notes for next session:** next **12.3 Stream consumer groups** (`XGROUP`, `XREADGROUP`, `XACK`, `XPENDING`, `XCLAIM`, `XAUTOCLAIM`, retention); design first. Streams are one record at `x:<name>` today (`stream.rs`): check its layout before choosing new prefixes for groups and pending entries.

## 2026-12-22 · Steps 11.1–11.7: Python, Go, Rust and Java SDKs 1.0 · home
- **Changed:**
  - Contract (additive): `HandshakeResponse` has `server_version` and `api_versions` (`data.proto`, engine `grpc.rs`; `/api/handshake` in `http.rs`), with every generated copy.
  - **11.1** `python-sdk/`: gRPC transport (`_grpc.py`), `transport="grpc"|"http"|"https"`, `server_version`, TLS options, version 1.0.0. **11.2** `go-sdk/`: `grpc.go`, `internal/pb`, `WithTransport`, `ServerVersion`, version 1.0.0, needs Go 1.23; `dashboard/` passes its transport explicitly.
  - **11.3, 11.4** `rust-sdk/` (crate `ssdiskdb`, name free on crates.io): async client with the whole catalog, tonic 0.14, generated `src/pb.rs` checked in (`codegen/`), HTTP behind the default feature `http`. **11.5–11.7** `java-sdk/` (`io.github.manojgowdain:ssdiskdb`, free on Maven Central): blocking thread-safe client with the whole catalog, JARs for classes, sources and Javadoc.
  - `test/rust/`, `test/java/`; `conformance/run.mjs`: `--rust`, and `<suite>` (HTTP) and `<suite>-grpc` for Python, Go, Rust and Java. CI job `sdks`, `go-sdk.yml` (Go 1.23, both transports), Dependabot for cargo and Maven. Docs: new Rust and Java pages, connection strings, upgrade guide, SDK overview and all Python and Go examples.
- **Deviation:** Python and Java use the compiled contract (a descriptor generated from `data.proto`) instead of protoc's generated classes. Those run only on a protobuf at least as new as the protoc that wrote them, and would pin it for every application.
- **Check:** `node conformance/run.mjs --rust <engine debug build>` → 12 of 12 suites pass (python, python-shared, go, go-shared, rust, java; HTTP and gRPC). Python `pytest` against Rust 154 passed, mypy clean, sdist and wheel build. `go vet` and `go test ./...` ok, integration on both transports ok. Rust: 13 unit tests, 5 doctests, integration on both transports, clippy 0, `cargo package` ok, dependency tree without engine or LevelDB crates. Java: `mvn verify` 15 unit tests, 8 integration tests on both transports, 69 KB JAR used by `test/java` as a separate application. TLS with a private CA connects in all four, and without the CA it is refused. Node: `node-sdk` 18/18, `legacy/node-0.x` 287/287. Documentation examples 46 Python and 42 Go, 0 failed; docs build ok.
- **Found and fixed on the way:** a Python program that never called `close()` hung at exit (grpcio's connectivity thread); a proxy's 502 on a write was reported as "not applied" instead of unknown (Go, Python, Rust).
- **Not run here:** `go test -race`, the new CI jobs, Linux and macOS.
- **Notes for next session:** nothing is committed or published. The Go and Python clients still say that Pub/Sub is not available to remote clients; add it to the SDKs when wanted (12.1 added the RPCs). `docs/content/ai.md` still describes 0.x connection strings (14.7).

## 2026-12-22 · Step 12.1f Request/reply, Stats and docs (12.1 Pub/Sub done) · office
- **Changed:** `engine/crates/ssdb-core/src/stats.rs` (`stats` gains `pubSub: {published, delivered, slowConsumers, subscriptions, requests, requestTimeouts}`); tests `grpc::pubsub_tests::request_reply_over_grpc` and `rest::pubsub_tests::request_reply_over_rest_and_stats`; `docs/content/features/publish-subscribe.mdx` rewritten for the 1.0 engine (subjects and wildcards, per-server channels, request/reply, slow-consumer limits, HTTP/SSE with curl, gRPC RPCs and errors, Stats, limitations; the Node tab now uses node-redis, as the 1.0 SDK helpers come in 12.9).
- **Check:** request/reply over gRPC (no responders `UNAVAILABLE "no responders"`, a gRPC responder answers via `Publish` to `_INBOX.…`, `timeout_ms: 100` → `DEADLINE_EXCEEDED` within 3 s, counters 3 requests / 1 timeout) and over REST (reply `pong`, 504 timeout, 400 bad `timeoutMs`, `/v1/stats` shows `pubSub`) → passed; all 8 pub/sub server tests pass; `cargo test --workspace` 140 passed, clippy 0, fmt ok. Docs: `npm run build` in `docs/` failed with a missing `build/__server/server.bundle.js` while the parallel session was using `docs/build`; `npx docusaurus build --out-dir <scratchpad>` → SUCCESS.
- **12.1 Pub/Sub is complete** (12.1a–12.1f). Next **12.2 Blocking operations**: design first (most commands already exist on RESP — BLPOP, BRPOP, BLMOVE, BRPOPLPUSH, BZPOPMIN/MAX, XREAD BLOCK; check how they wait today before writing the spec).

## 2026-12-22 · Step 12.1e Pub/Sub REST and SSE · office
- **Changed:** `engine/crates/ssdb-server/src/rest.rs`: `POST /v1/publish` `{subject, message, encoding?: utf8|base64, replyTo?}` → `{receivers}`; `POST /v1/request` `{subject, message, encoding?, timeoutMs?}` → `{subject, message, encoding, replyTo?}` (503 no responders, 504 timeout); `GET /v1/subscribe?subject=…` (repeatable) → SSE `event: message` with JSON data (binary as base64), `: ping` every 15 s, `x-accel-buffering: no`, `event: error` on slow consumer; same auth (Bearer + X-Server-Id, Basic, X-API-Key; never a key in the URL) and CORS as the rest of `/v1`; namespace `client:<id>:` as RESP and gRPC. Tests `rest::pubsub_tests`.
- **OpenAPI not changed:** `api-spec/openapi.json` is generated from the 0.x code (`legacy/node-0.x/dashboard/http-api.ts`, checked by `export-openapi.cjs --check`), which takes no new work; the three routes are documented on the docs page (12.1f). Move the contract to 1.0 with the release docs (Phase 14).
- **Check:** `cargo test -p ssdb-server --lib rest::pubsub_tests` → 2 passed (SSE gets REST utf8 and base64 publishes and a core publish in the namespace, CORS header, closing drops the listener; 401 without key, 400 bad subject / missing subject / bad base64 / no subject on subscribe, 405 POST subscribe, 503 request with no responders, preflight 204 allowed origin, 403 other). By hand: engine debug build, `ssdiskdb server add app1 secret-key-1`, `curl -N -u app1:… /v1/subscribe?subject=orders.%3E` received the `curl … /v1/publish` message (`{"receivers":1}`). `cargo test --workspace` 138 passed, clippy 0, fmt ok.

## 2026-12-22 · Step 12.1d Pub/Sub over gRPC · office
- **Changed:** `proto/ssdiskdb/v1/data.proto` (additive: `Publish(PublishRequest) → PublishResponse`, `Subscribe(SubscribeRequest) → stream PubSubMessage`, `Request(PublishRequest) → PubSubMessage`; messages `PublishRequest{subject,payload,reply_to,timeout_ms}`, `PublishResponse{receivers}`, `SubscribeRequest{subjects}`, `PubSubMessage{subject,payload,reply_to}`). `engine/crates/ssdb-server/src/grpc.rs`: the three RPCs in the caller's server namespace (`client:<id>:`, same as RESP after `AUTH <id> <key>`); errors invalid subject `INVALID_ARGUMENT`, no responders `UNAVAILABLE`, timeout `DEADLINE_EXCEEDED`, slow consumer ends the stream with `RESOURCE_EXHAUSTED`; a cancelled stream drops its listener. Proto copies and embedded schemas: `node-sdk/proto/ssdiskdb.proto` + `src/grpc/proto-schema.generated.ts`, `legacy/node-0.x/proto/ssdiskdb.proto` + `core/grpc/proto-schema.generated.ts` (sync-proto + embed-proto).
- **Check:** `cargo test -p ssdb-server --lib grpc::pubsub_tests` → 2 passed (RESP `PUBLISH` → gRPC stream with `orders.*` and `audit.>`, `*` one level only, binary payload, server s2 sees nothing of s1; gRPC `Publish` → RESP `SUBSCRIBE`, other server's publish reaches 0, bad subjects `INVALID_ARGUMENT`, no or wrong key `UNAUTHENTICATED`, dropping the stream removes the listener). `node legacy/node-0.x/scripts/check-proto.cjs` → data.proto 29 RPCs, admin.proto 41, contract OK; `sync-proto --check` and `embed-proto --check` OK in both Node packages. `cargo test --workspace` 136 passed, clippy 0, fmt ok. `cd node-sdk && npm test` 18/18; `cd legacy/node-0.x && npm test` 287/287 (a first run had 1 failure that did not repeat; the other session's servers were running at the time).
- **Not done here (other session's paths):** Go stubs `go-sdk/internal/pb/*.pb.go` and Python `python-sdk/src/ssdiskdb/_data_proto.py` are untracked work of the parallel Phase 11 session, generated from the old proto; regenerate them (see STATUS.md). Old stubs still work, they just lack the new RPCs.
- **Notes for next session:** next **12.1e**: `POST /v1/publish`, `POST /v1/request`, `GET /v1/subscribe` (SSE) in `rest.rs`, OpenAPI via `legacy/node-0.x/scripts/export-openapi.cjs` (check how 1.0 REST routes are added to `api-spec/openapi.json` first).

## 2026-12-22 · Step 12.1c RESP on the new pub/sub core · office
- **Changed:** `engine/crates/ssdb-server/src/resp.rs`: `SUBSCRIBE`/`PSUBSCRIBE` listen in the connection's namespace (`client:<server-id>:`, empty without an identity) with `Pattern::Exact`/`Pattern::Glob`, so globs match the name without the prefix and the prefix is no longer stripped by hand; `PUBLISH` takes binary payloads (channel names must still be UTF-8: `-ERR channel names must be UTF-8`); a subscription closed as `SlowConsumer` sets a per-connection `closing` watch and the connection ends at once, also while a push write is blocked on a client that does not read. New tests `resp::pubsub_tests` (loopback server, raw RESP): binary message and pattern delivery, UTF-8 channel error; a subscriber that stops reading while 256 KiB messages are published is cut off (`PUBLISH` returns 0), its socket reaches EOF, and the server keeps serving.
- **Check:** `cargo test -p ssdb-server --lib pubsub_tests` → 2 passed; `cargo test --workspace` (Windows) all passed; clippy 0 warnings; fmt ok. By hand (no redis-cli or Docker here): engine debug build with `--resp-port 16379` in the scratchpad, node-redis 4 and ioredis from `test/node/node_modules`: SUBSCRIBE/PUBLISH `hello`, PSUBSCRIBE `orders.*` gets `orders.new`, `PUBSUB NUMSUB news` = 1, ioredis binary `00 ff 0d 0a 07` delivered byte for byte.
- **Notes for next session:** two `ssdiskdb-server.exe` from another session's scratchpad (ports 28971/29971) were running; left alone. Next **12.1d**: gRPC `Publish`/`Subscribe`/`Request` in `data.proto`.

## 2026-12-22 · Step 12.1b Pub/Sub core broker · office
- **Changed:** `engine/crates/ssdb-core/src/pubsub.rs` rewritten: `Message { channel, payload: Vec<u8>, reply_to }`; listeners carry a namespace (empty = every channel, raw names, as the admin API needs) and patterns `Exact` / `Glob` (Redis) / `Subject` (NATS `*`, `>`), a message matching several patterns is delivered once; `validate_subject` (length 256, 16 tokens, whole-token wildcards, `>` last, no wildcards when publishing); bounded queues (4 096 messages / 8 MiB) — a full listener is removed and its stream ends with `Closed::SlowConsumer` after draining; `subscribe_subjects`, `publish_message`, `publish_subject`, `request` (inbox `_INBOX.<22 base62>`, `NoResponders` at once, `Timeout`, default 5 s, max 60 s); `pubsub_stats()` counters. Old API (`subscribe`, `psubscribe(_any)`, `publish(&str,&str)`, `pubsub_channels`, `numsub`) kept on raw names. Callers adapted: `ssdb-server/src/resp.rs` (Message fields), `admin.rs` (payload to text, lossy). `rest.rs`: one clippy `needless_borrow` from 10.4.
- **Check:** `cargo test -p ssdb-core --lib pubsub` → 7 passed (wildcards, namespaces, validation, slow consumer by count and by bytes, request/reply, old behaviour); `cargo test --workspace` (Windows) → all passed; `cargo clippy --workspace --all-targets` 0 warnings; `cargo fmt --check` ok.
- **Notes for next session:** RESP still subscribes with raw `prefix + channel` on the empty namespace and strips the prefix itself; 12.1c moves it to `listen(prefix, …)`, accepts binary `PUBLISH` and closes the connection on `Closed::SlowConsumer`. Server tests were run on Windows only this step.

## 2026-12-22 · Step 12.1a Pub/Sub design · office
- **Order:** the user moved Phases 12 and 13 ahead of 14.9–14.11 and Phase 11 (see STATUS.md).
- **Changed:** `docs/superpowers/specs/2026-12-22-pubsub.md` (new: what exists — RESP pub/sub with Redis globs on an unbounded in-process broker, nothing on gRPC/REST; design — NATS subjects scoped by server namespace, bytes payloads, `reply_to`, bounded queues with slow-consumer close, gRPC `Publish`/`Subscribe`/`Request`, REST `publish`/`request` and SSE `subscribe` with header auth only, counters, limits), `project-phases/phases/phase-12-new-modules.md` (12.1 split into 12.1a–12.1f with Checks), STATUS.md.
- **Check:** spec exists and 12.1a–12.1f are listed with Checks → passed.
- **Notes for next session:** next is **12.1b Core broker** in `engine/crates/ssdb-core/src/pubsub.rs`. Callers of `publish`/`subscribe` today: `ssdb-server/src/resp.rs` only (RESP strips the `client:<id>:` prefix itself; the new filters carry the namespace).

## 2026-12-22 · Follow-ups: backup files through the sandboxed service, Redis listener of the service · office
- **Backup files and the service sandbox.** The systemd engine runs with `PrivateTmp` and `ProtectHome`, so `ssdiskdb backup /tmp/x`, `export ~/x` and the reverse (`restore`, `verify`, `import`) used paths the engine could not reach (9.14 had made the CLI report it). New admin RPCs `StreamFileOut` (backup, export) and `StreamFileIn` (restore, verify, import) in `proto/ssdiskdb/v1/admin.proto`: the engine works on a private temporary folder in its backups folder (`.stream-*`, removed afterwards, never listed) and streams the bytes; the report carries no engine path. Engine: `admin.rs`, `admin_backup.rs` (`stream_file`). CLI: new `cmd/ssdiskdb/filestream.go`; `backup.go` streams and the CLI writes the file itself (temporary file next to it, renamed when complete; nothing left on failure), as the calling user with mode 0600; it falls back to the path calls for engines without the RPCs (Unimplemented) and when the file or folder does not exist here. `internal/engine/engine.go`: **streams now carry the admin token** (the CLI only had a unary interceptor, so no stream call could authenticate). Go stubs regenerated (protoc 36.2 from protoc-bin-vendored, protoc-gen-go v1.36.6, protoc-gen-go-grpc v1.5.1 from the module cache; regenerating the old proto reproduced the committed files byte for byte) in `cli/` and `dashboard/internal/engine/pb`. Tests: `filestream_test.go` (real gRPC loopback: backup/export written here, failure leaves no file, restore/verify/import send 200 KB in several messages, missing file falls back), `engine_test.go` (token on unary and stream calls), old-engine fallback through the existing fakes.
- **Redis listener of the service.** 0.5's service opened a Redis port with a generated password and the docs still promise it; 1.0's did not. `cli/service/redis.go` (new): a new installation writes `resp_port` (6379, or 6380 when taken) and a random `resp_password` into the engine config, which is kept on reinstall: `/etc/ssdiskdb/config.toml` (0640 root:ssdiskdb) on Linux, `<service home>/config.toml` (0600, passed with `--config` only when present, so older installs still start) on macOS and Windows. `ssdiskdb service url` prints `redis://default:<password>@127.0.0.1:<port>` from that file (a note for users who cannot read it). Tests `service/redis_test.go`.
- **Check:** systemd container (`PrivateTmp=yes`, `ProtectHome=yes`, `User=ssdiskdb`): `SSDISKDB_TEST_SERVICE=1 bash test/cli/cli.sh` with files in `/tmp` (no `SSDISKDB_TEST_FILE_DIR`): **72 passed, 0 failed, 0 skipped** (before the token fix: 5 failed); backup to `/tmp`, export to `/root`, verify, restore, import all through the service; no `.stream-*` left. Fresh install: config 0640 root:ssdiskdb with `resp_port = 6379`; `service url` shows the Redis URL to root and a note to another user; RESP without password `-NOAUTH`, wrong password `-WRONGPASS`, with password SET/GET work and the CLI reads the key; reinstall keeps the file. `bash cli/service/test-systemd.sh` on the new image: passed. Docker: test-port (cli, http, dashboard-api, start 20/20), data 16/16, backup files 30/30, maintenance 24/24, accounts 40/40. `cargo test -p ssdb-server` passed; `go test` (cli, dashboard), `go vet` (windows, linux, darwin, freebsd builds), golangci-lint (linux) cli and dashboard 0 issues; `node legacy/node-0.x/scripts/check-proto.cjs`: proto contract OK (41 RPCs).
- **Notes for next session:** `docs/content/developer-tools/cli.md` still describes 0.x `service install` options (`--no-redis`, `--env-file`, `--name`) and `~/.ssdiskdb/data`; rewrite with 14.7. Next is **14.9 Benchmark 2**.

## 2026-12-22 · Step 9.9 Backup schedule, and AWS S3 compatibility · office
- **Changed:** `engine/crates/ssdb-core/src/object_storage.rs` rewritten for AWS S3 and other S3-compatible services (same public API): the endpoint can be left out for AWS (`https://s3.<region>.amazonaws.com`); virtual-hosted addressing (`<bucket>.s3.<region>.amazonaws.com`) by default on amazonaws.com, path-style for dotted bucket names and for other services, `addressing: "virtual" | "path"` to choose; `sessionToken` (temporary credentials: STS, SSO, roles) signed as `x-amz-security-token`; multipart upload above 64 MiB (16 MiB parts, at most 9 000), so no 5 GiB limit, with AbortMultipartUpload when a part fails; errors carry S3's code and message and name the bucket's region when the region is wrong (from `x-amz-bucket-region` or the error body); request timeout 300 s. `backup_manager.rs`: stores the AWS endpoint implied by the region; keeps a stored session token when the secret is kept. `ssdb-server/src/admin_backup.rs`: the status no longer shows `sessionToken` (it showed every field but the secret). CLI `backups.go`: `connect` without `--endpoint` for AWS (refused for `--region auto`), `AWS_SESSION_TOKEN`, `--addressing`, help text. Dashboard `providers.ts`: AWS permission hint. Docs: `guides/backup-to-s3.mdx` (AWS by region, temporary keys, addressing, multipart, IAM policy adds `s3:AbortMultipartUpload`, new wrong-region message), `developer-tools/cli.md`, `features/backup-restore.mdx`. `cli/test-backups.sh`: `SSDISKDB_TEST_S3_CREATE=1` creates and removes its own bucket (curl `--aws-sigv4`), new cases (R2 needs an endpoint, bad addressing, and against real storage: wrong secret refused with 403 and nothing saved).
- **Check:** MinIO's image still cannot be pulled here, so the S3 server was **SeaweedFS 3.97** (`chrislusf/seaweedfs`, already present), which checks SigV4 signatures (unsigned requests get 403). `bash cli/test-backups.sh` in Linux Docker with the engine built from current source: **36 passed, 0 failed** (connect probe, upload, list here + storage, fetch, restore, delete remote, create --upload, scheduled uploads, disconnect, wrong secret). New ignored test `object_storage_live` (`SSDB_S3_ENDPOINT`…) against SeaweedFS: single upload, list, download, a 12 MiB multipart upload in 5 MiB parts read back byte for byte, wrong secret 403, scheduled backup uploaded by the backup manager: passed. Unit tests: 6 passed (signing, AWS addressing, session token, multipart and abort, region in errors, loopback). `cargo test --workspace` 127 passed; fixture run of test-backups 34/34, test-backup 30/30; `go test`, `go vet`, golangci-lint (linux) 0 issues; dashboard vitest 89 passed, typecheck ok; docs build ok (3 old warnings).
- **Not tested:** a real AWS account (needs the person's keys): run `SSDB_S3_ENDPOINT=https://s3.<region>.amazonaws.com SSDB_S3_REGION=<region> SSDB_S3_ACCESS_KEY=… SSDB_S3_SECRET_KEY=… cargo test -p ssdb-core object_storage_live -- --ignored` (it creates and deletes its own bucket; for AWS virtual addressing leave the endpoint out of the settings).
- **Notes:** golangci-lint on Windows (GOOS=windows) reports 12 old errcheck findings in `cli/service/*windows*.go` and `native.go`; CI lints on Linux.

## 2026-12-22 · Step 10.4 Transport option · office
- **Changed:** `node-sdk/src/connect.ts` (new: URI parsing and `connect()` shared by both entries, with no transport import), `src/index.ts` (Node, Bun, Deno: gRPC by default), `src/browser.ts` (new browser entry: HTTP only, no gRPC code), `src/wire-json.ts` (no `node:buffer` import: Buffers where the runtime has them, `Uint8Array` in browsers). `connect(uri, { type: "grpc" | "http" | "https" })` on the plain `ssdiskdb://` URI: gRPC by default with no `+grpc`; `http`/`https` use the REST API at `http(s)://<host>[:port]`; in a browser the default is `https` (`http` for localhost) and `grpc` is refused with a clear error; a `type` that disagrees with a `ssdiskdb+…://` alias, an unknown type and `?tls=` with HTTP are errors. `package.json` exports a `browser` condition (first, so bundlers pick it) and `./browser`; `deno.json`/`jsr.json` export `./browser`.
- **Engine:** `/api/handshake`, `/api/heartbeat` and `/api/rpc` (the SDKs' HTTP transport) had no CORS, so a browser could not connect at all; they now answer like `/v1`: preflight 204 for an origin in `--cors-origins` (403 otherwise) and CORS headers on answers (`engine/crates/ssdb-server/src/http.rs`, shared `add_cors` in `rest.rs`).
- **Docs:** `node-sdk/README.md` (type table, browser section with CORS and key advice, Redis clients use `redis://`/`rediss://`), upgrade guide, Node.js SDK page (connect section), connection-strings guide (new "Node.js 1.0" section).
- **Check:** `npm test` in node-sdk **18/18** (6 new: each type, alias conflicts, bad values, connect over HTTP to a stand-in, browser defaults and refusal, browser entry loads no gRPC module and is the first export condition). `node scripts/test-runtimes.mjs`: Node 20, Bun 1.3.1 and Deno 2.9.9, each **14/14** features over gRPC, `ssdiskdb+http://` and the new plain URI with `{ type: "http" }`, plus the REST examples (Windows), and Node again on Linux (Docker) against the engine with the CORS change. New `node scripts/test-browser.mjs`: `deno bundle --platform=browser` (25 KiB, no gRPC code), then headless Chrome against the engine (Docker, `--cors-origins`): **11/11** (default HTTP on localhost, gRPC refused, connect, text, JSON, binary as Uint8Array, hash, TTL, explicit type http, cleanup). Preflight: 204 for the allowed origin, 403 for another. `cargo test -p ssdb-server` (Docker) and `cargo fmt --check` passed; `deno check` of both entries; `cd docs && npm run build` passed (3 old warnings: long descriptions on rate-limit how-to pages); `cd legacy/node-0.x && npm test` 287/287.
- **Notes:** the Node.js SDK docs page still describes 0.x apart from its connect section (rewrite in 14.7). The connection-strings guide keeps its other-language sections until Phase 11 brings the option to those SDKs.

## 2026-12-22 · Step 9.14 CLI test port · office
- **Changed:** `test/cli/cli.sh` now tests the 1.0 Go CLI (the 0.5 cases, same data lines so `cli/test-data.sh` still reads them, plus a "0.x" section porting every case of `legacy/node-0.x/tests/cli.test.js`, `cli-ttl.test.js` and `cli-maintenance.test.js`); `test/cli/http.sh` and `dashboard-api.sh` take their addresses and credentials from the environment (`SSDISKDB_TEST_ENV_SET=1`, `SSDISKDB_HTTP_URL`, `SSDISKDB_DASHBOARD_URL`), and `dashboard-api.sh` now exits non-zero on failures. New check `cli/test-port.sh`: throwaway engine and dashboard, admin and two server ids, then the three scripts and the `cli-cache.test.js` cases through `ssdiskdb start`.
- **CLI fixes found by the port:** `--version` flag; unknown commands print the 0.x "Unknown command: x" (exit 1); every command has help text; `ssdiskdb start` runs `ssdiskdb-server` and `ssdiskdb-dashboard` found next to the CLI or on PATH, passes engine options through and wires the dashboard as the service does (`--dashboard-port`, `--no-dashboard`; `--command` still works) — before, it failed without `--command` (new `cli/cmd/ssdiskdb/lifecycle.go`); `ssdiskdb health` checked `:8970/health`, which the dashboard's page fallback answers with 200 even when the engine is down — it now checks the engine's `/health` (`--port`, default 8971) and fails unless the status is `ok`, plus the dashboard with `--dashboard-port`; new `ssdiskdb service url`; `backup` and `export` fail when the file the engine wrote is not visible to the caller (see notes). Tests `lifecycle_test.go`, `TestEngineWroteVisibly`.
- **Engine:** a bad number for `--cache`, a port or another numeric option now names the option (`--cache (or SSDISKDB_CACHE_ENTRIES) must be a positive whole number, not "lots"`) instead of `ParseIntError { kind: InvalidDigit }`. Test `bad_numbers_name_the_flag`.
- **Dashboard:** `GET /api/keys?namespace=all` returned nothing ("all" was compared as a server id); it now means every namespace. Test `TestNamespaceFilter`.
- **Check:** `bash cli/test-port.sh` in Docker (dev image): cli.sh **73 passed**, 2 skipped (service status and logs need an installed service), http.sh **27/27**, dashboard-api.sh **14/14**, start and cache **20/20**: 0 failed. In a systemd container with the service installed: `SSDISKDB_TEST_SERVICE=1 SSDISKDB_TEST_FILE_DIR=/var/lib/ssdiskdb bash test/cli/cli.sh` **72 passed, 0 skipped**. Earlier checks rerun with the final code: data 16, maintenance 24, backup 30, backups 32, accounts 40, migrate 43 (Redis 7.4), self 25, `cli/service/test-systemd.sh` passed. `go test ./...` for cli and dashboard, golangci-lint 0 issues (cli, dashboard), `cargo test -p ssdb-server` (Docker) and `cargo fmt --check` passed.
- **Not done here:** clippy (not in the dev image; CI runs it). The Windows engine binary could not be rebuilt on this machine (no cmake), so `cli/test-port.sh` ran on Linux only.
- **Follow-ups for the user:** (1) `backup`, `export`, `restore`, `verify` and `import` pass a file path to the engine, which reads or writes it itself; the systemd service has a private /tmp and cannot see home folders, so these need a folder the service can reach. The CLI now says so instead of reporting success. Streaming the file through the admin API would remove the limit (a proto change). (2) The 1.0 service units do not start the Redis (RESP) listener, which the 0.5 service did; `service url` therefore prints no Redis address, while the 0.5 docs (run-in-background, migrate-from-redis, resp) still promise one.

## 2026-12-22 · Step 9.13 Self-management · office
- **Changed:** `cli/cmd/ssdiskdb/self.go` (new) on the G.8 layout (`<root>/<version>/bin/…`, `<root>/current` link, `<root>/previous`, command links in `~/.local/bin` or `/usr/local/bin`; root found from the running binary, `--install-root` or `SSDISKDB_INSTALL_ROOT`). `self update [--version x.y.z]` reads `SHA256SUMS` from the release (GitHub, or `SSDISKDB_RELEASE_URL`; latest from `/latest/download/`), downloads `ssdiskdb-<v>-<os>-<arch>.tar.gz`, checks the SHA-256, unpacks only regular files and folders inside the install folder, checks `VERSION` and the three binaries, then switches `current` atomically; any failure installs nothing. `self rollback` switches back to `previous`. `self uninstall --yes` removes a system service if one is installed, the links and the version folders, and keeps data; `--purge-data --yes` deletes the install root (plus `/var/lib/ssdiskdb` and `/etc/ssdiskdb` for `/opt/ssdiskdb`). Windows gets a clear error until `install.ps1` (14.3). `main.go`: no placeholder commands are left. Tests `self_test.go` (local release server: update, checksum, path traversal, rollback, uninstall, purge, refusals; Linux and macOS); check `cli/test-self.sh`.
- **Check:** `bash cli/test-self.sh` in a disposable Linux container (dev image): rc1, rc2 and rc3 bundles built from this tree (CLI versions set with `-ldflags`, real engine and dashboard binaries), served by a local release server; rc1 installed as install.sh will. **25 passed, 0 failed**: update to rc2 (version, links, engine starts), same version, bad checksum installs nothing, missing release, rollback, update to latest, data untouched, uninstall needs `--yes`, uninstall keeps data, reinstall, purge needs `--yes`, purge removes the root, a binary outside an install is refused. `go test ./...` on Windows and Linux, golangci-lint: passed, 0 issues.
- **Not covered here:** the system-wide layout (`/opt/ssdiskdb` with the systemd units) is exercised by the installer matrix in 14.4.

## 2026-12-22 · Plan: transport option and benchmark 2; chart fix · office
- **Plan (user, 2026-12-22):** plan G.3 gains the transport option `connect("ssdiskdb://key@host[:port]/server-id", { type: "grpc" | "http" | "https" })` (gRPC by default, so `ssdiskdb+grpc://` is never needed; browsers default to HTTPS and refuse gRPC; Redis clients keep `redis://`/`rediss://`), as new step **10.4** and a Phase 11 note for every SDK. Plan G.9 gains a published second benchmark, new steps **14.9–14.11** (load generator measuring the engines themselves, docs page, dashboard view). Why: the 6.20 run used one Node client sending requests one at a time, so it mostly measured the client; with the cache on Rust was 1.1–3.6x faster, with it off some single-key operations were slower (SET 0.76x, scan 0.61x). The new report shows every operation, slower ones included. Order: 9.13–9.14, 10.4, 14.9–14.11, then Phase 11. Release total 146, all 200.
- **Chart fix:** the user saw dashboard lines running left out of the charts over the sidebar. Cause: the dashboard on port 8970 (container `ssdiskdb-dev-6642f9-local`) was built at 10:10, before the 9.6 fix (12:13). Hardened anyway in `dashboard/web/src/components/LineChart.tsx`: samples outside the window are dropped one by one and sorted by time (the 9.6 fix assumed time order), and lines are clipped to the plot with an SVG clipPath. New vitest case for out-of-order samples. Checked in Chrome on a fresh build after 2.5 minutes of load: all six charts clipped, every line starts inside the plot. vitest 89 passed (twice), typecheck and build passed.
- **Note:** commit `db64813` ("fix") has the first version of the new chart test, whose window was wrong (it fails); the corrected test is in the working tree.

## 2026-12-22 · Step 9.12 Redis migration, part 2 · office
- **Changed:** `cli/internal/migrate/migrate.go` and `target.go` (new): `Migrate` (dry run, `skip|overwrite|fail` conflicts, retries with backoff, absolute-expiry TTLs, expired and vanished keys, capped report lists with exact counts, 8 keys in parallel), `Verify` (presence, type, value, TTL with tolerance), a RESP target and a native target that writes through the engine admin API (`CallUnscoped`, binary values as `{"$ssdb":"buffer"}`). `ssdiskdb migrate redis` (`--target <url>` or the engine via `--path/--admin/--token-file`, `--dry-run`, `--on-conflict`, `--match`, `--batch`, `--retries`, `--verify`, `--ttl-tolerance`, `--report <file>`, `--json`; progress on stderr) and `ssdiskdb migrate verify`; exit 1 on failures, an abort or differences. Report JSON has 0.5's fields.
- **Check:** `bash cli/test-migrate.sh` with a real Redis 7.4 container and two throwaway Rust engines: **43 passed, 0 failed** on Windows and in Linux Docker. The `redis-migration.test.js` scenarios: every supported type with TTLs and a binary value, verified and written to the report file; verification finds the missing list, changed hash and sorted set, and the lost TTL; skip, overwrite (replaces, does not append), fail (aborts), `--match`; migration into a second engine through its RESP listener, verified; real-Redis edge cases fail per key (infinite score, binary key, binary hash field) while the rest is copied. The scripted-server edge cases are Go tests. Same Docker run: accounts 40/40. golangci-lint: 0 issues.
- **Notes for next session:** next is **9.13 Self-management** (`self update/rollback/uninstall` on the G.8 install layout), checked in a container. 9.9 is still waiting for a MinIO image.

## 2026-12-22 · Step 9.11 Redis migration, part 1 · office
- **Changed:** `cli/internal/resp/client.go` (new): a small RESP2 client (redis:// and rediss://, AUTH with user and password, SELECT, pipelining, reconnect, `Redact`), port of `legacy/node-0.x/core/resp/client.ts`. `cli/internal/migrate/source.go` (new): the scanner of `legacy/node-0.x/core/migrate/redis.ts` (SCAN, pipelined TYPE and PTTL, GET, HSCAN and SSCAN deduplicated, LRANGE and ZRANGE paged, finite-score and UTF-8 checks) and `AnalyzeCommands` (INFO commandstats) against the Rust engine's RESP command table, which a test keeps equal to `COMMANDS` in `engine/crates/ssdb-server/src/resp/data_commands.rs`. `cli/cmd/ssdiskdb/migrate.go` (new): `ssdiskdb migrate commands --source <url> [--json]` (or `SSDISKDB_MIGRATE_SOURCE`), output as 0.5. `cli/redis-cmd.mjs`: a dependency-free RESP tool the check uses to fill Redis.
- **Check:** `SSDISKDB_TEST_REDIS=redis://… bash cli/test-migrate.sh` against a **real Redis 7.4 container** (`redis:7.4-alpine`, loopback or a private Docker network): the 9.11 cases (commands lists SET with its call count and flags XGROUP as unsupported, JSON, source from the environment, errors; the scanner classifies all 8 keys in a dry run: 7 migratable by type, the stream reported by key, nothing written) pass, on Windows and in Linux Docker; the whole script is 43/43 (see 9.12). Go tests in `cli/internal/migrate` (scripted fake Redis: transient LOADING retried, infinite score, binary key, command analysis order). golangci-lint: 0 issues.

## 2026-12-22 · Step 9.10 Accounts and keys · office
- **Changed:** `cli/cmd/ssdiskdb/accounts.go` (new). `credentials --username --password|--password-file` and `subaccount create|remove|list` write the dashboard's `dashboard.sqlite` directly (plan E.4): `--dashboard-dir`, `SSDISKDB_DASHBOARD_DATA_DIR`, `SSDISKDB_SERVICE_HOME/dashboard` or `~/.ssdiskdb/dashboard`. The file must already exist (the dashboard owns the schema). They use the dashboard's username and password rules and its `scrypt$16384$8$1$…` hash, and accept 0.x SHA-256 hashes when checking the admin password. `subaccount create/remove` ask for the admin password on standard input, as 0.5 did, or read `--admin-password-file`. Changing the admin signs out admin sessions; changing or removing a sub-account signs out its sessions, as the dashboard does. `server add [key]|remove|list [--show-keys]|block|reissue` go through the engine admin API (J-1: keys belong to the engine); output as 0.5 (`ssdb_…1234` unless `--show-keys`). `main.go`: registers them. `cli/go.mod`: Go 1.26 (as the dashboard), `modernc.org/sqlite` v1.64.0 and `golang.org/x/crypto` v0.37.0 (the dashboard's versions, from the module cache). Tests `accounts_test.go` (they build `dashboard.sqlite` from the dashboard's own migration file); check `cli/test-accounts.sh`.
- **Check:** `bash cli/test-accounts.sh` with a throwaway Rust engine **and a real ssdiskdb-dashboard**: **40 passed, 0 failed** on Windows and in Linux Docker. The dashboard signs in the admin, junior and senior accounts the CLI created, refuses the old admin password and a removed sub-account, and lists servers the CLI added; server keys work on the engine's `/api/handshake`, stop working when blocked, and the old key is gone after `reissue`. Same Docker run: data 16/16, maintenance 24/24, backup files 30/30, backups (fixture) 32/32. `go test`, `go vet`, golangci-lint: passed, 0 issues.
- **Notes for next session:** 9.9 is still waiting for a MinIO image (Docker Hub `minio/minio` says the repository does not exist, quay.io answers 401). Next is **9.11 Redis migration, part 1** (`migrate commands` and the scanner of `legacy/node-0.x/core/migrate/redis.ts`), checked against a Redis container (`redis:7.4-alpine` is pulled).

## 2026-12-22 · Step 9.9 Backup schedule: blocked on MinIO · office
- **Changed:** `cli/cmd/ssdiskdb/backups.go` (new): `ssdiskdb backups [list]`, `create [--encrypt] [--upload]`, `upload <name>`, `fetch <name>`, `restore <name> --yes [--merge]`, `delete <name> --yes [--remote]`, `schedule --every <min> [--keep <n>] [--upload]` / `--off`, `connect --endpoint --region --bucket [--folder]` (keys only from `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`), `disconnect`, with `--json`, `--path`, `--admin`, `--token-file`, `--passphrase-file`, all through admin `ManageBackups`. Text output is the one from `legacy/node-0.x/cli/backups.ts`. Tests `backups_test.go`; check `cli/test-backups.sh` with the loopback S3 stand-in `cli/s3-fixture.mjs` (or real storage through `SSDISKDB_TEST_S3`).
- **Check run:** `bash cli/test-backups.sh` against the fixture: **32 passed, 0 failed** on Windows and in Linux Docker (connect probe, upload, list here + storage, delete local, fetch, restore with safety backup, delete remote, create --upload, scheduled uploads, disconnect). `go test`, `go vet`, golangci-lint: passed, 0 issues.
- **Not ticked:** the Check is "against MinIO"; no MinIO image here and pulling it needs the person's OK. Run the same script against MinIO to tick 9.9 (see Blockers in STATUS.md).
- **Also:** fixed the STATUS blockers line that the recorder had turned into "None for 9.9.8.7.".

## 2026-12-22 · Step 9.8 Backup files · office
- **Changed:** `cli/cmd/ssdiskdb/backup.go` (new): `backup <file> [--encrypt] [--no-compress]`, `restore <file> --yes [--merge]`, `verify <file>`, `export <file.jsonl>`, `import <file.jsonl> --yes [--replace]`, `scan [search] [--limit] [--type] [--cursor]`, all with `--json`, `--path`, `--admin`, `--token-file`, through admin `BackupToFile`, `RestoreFromFile` (confirmed), `VerifyBackupFile`, `ExportData`, `ImportData` (confirmed) and `KeysPage`. File paths are sent absolute. The passphrase comes from `--passphrase-file` or `SSDISKDB_BACKUP_PASSPHRASE`; `--encrypt` without one is refused before any call. When the engine is not running (no admin token, or the admin port is closed) and `--path` is given, `restore` runs `ssdiskdb-server restore --path <dir> <file> --mode …` offline, passing the passphrase in the environment, not on the command line. Text output matches 0.5 (`Backup written: …`, `Restored N records from … (mode; N already expired).`, `OK: … content verified` / `checksum only` / `FAILED: …` with exit 1, `Exported …`, `Imported …`, scan lines and `-- more: --cursor '…'` / `-- end`). `main.go`: registers them (placeholders gone) and sets `SilenceErrors`, so cobra no longer adds its own "Error:" line next to the one `main` prints. Tests `cli/cmd/ssdiskdb/backup_test.go`; check script `cli/test-backup.sh`.
- **Check:** `bash cli/test-backup.sh` (throwaway Rust engine, Go CLI from this tree): **30 passed, 0 failed** on Windows and in Linux Docker. Round-trip: encrypted backup → verify (content verified with the passphrase, checksum only without) → data changed → restore → old values back and the extra key gone; merge restore keeps other keys; a damaged file fails verify with exit 1; export 2 lines → import; scan shows `s:a`, pages with `--limit 1`, `--json`; offline restore into the stopped folder brings the value back after restart. Same session in Docker: `cli/test-maintenance.sh` 24/24 and `cli/test-data.sh` 16/16 (after the `SilenceErrors` change). `go vet`, `go test -count=1 ./...` and golangci-lint (`GOOS=linux`, LF copy): passed, 0 issues.
- **Note:** `verify` needs a running engine (0.5 verified a file locally). The engine has no offline verify; the dashboard and CLI run on the engine host.
- **Notes for next session:** Phase 9 is 8/14. Next is **9.9 Backup schedule**: the `backups …` subcommands of `legacy/node-0.x/cli/backups.ts` through admin `ManageBackups(action, input_json)`, `BackupNow`, `BackupStatus`; Check against MinIO (the MinIO image/binary access is a known blocker; the local object-storage fixture worked before).

## 2026-12-22 · Step 9.7 Maintenance · office
- **Changed:** `cli/cmd/ssdiskdb/maint.go` (new): `info [--count-keys]`, `usage [--top N] [--json]` (text form ported from `legacy/node-0.x/cli/usage.ts`), `check [--repair]` (prints the report; exit 1 when `ok` is false), `compact`, `readonly on|off [--reason]`, each through the engine admin API (`Info`, `Usage`, `CheckIntegrity`, `Compact`, `SetReadOnly`) with `--path`, `--admin`, `--token-file`, `--json`; `repair --path` runs `ssdiskdb-server repair --path` offline (found with `--server`, `SSDISKDB_SERVER_BIN`, next to `ssdiskdb`, then PATH) and says to stop the server when LevelDB's LOCK refuses. `main.go` registers them (the `info` placeholder is gone) and exits with a command's own status (`exitCode`) without an extra error line. Tests `cli/cmd/ssdiskdb/maint_test.go` (fake admin API; the usage text is compared with the exact output of the 0.5 `formatUsage` for the same report). Check script `cli/test-maintenance.sh`.
- **Check:** `bash cli/test-maintenance.sh` with a throwaway Rust engine and the Go CLI built from this tree: **24 passed, 0 failed** on Windows (git-bash) and in Linux Docker (`ssdiskdb-dev:f55dc52b481f`). It ports the maintenance parts of `legacy/node-0.x/tests/cli-maintenance.test.js` tests 1–2: info --count-keys (2 keys), usage text and JSON, check and check --repair, compact, readonly on → write refused with READONLY → read works → off → write works, repair refused on a running database, repair offline, then check --repair, 3 keys and the value after restart. `go vet` and `go test -count=1 ./...` passed; golangci-lint v2.16 `GOOS=linux` on an LF copy: 0 issues.
- **Not ported here:** the backup, verify, restore, export, import and scan parts of test 1 (step 9.8), and `health --path` (the Go `health` is the lifecycle HTTP check from 9.3).
- **Notes for next session:** Phase 9 is 7/14. Next is **9.8 Backup files**: `backup`, `restore`, `verify`, `export`, `import`, `scan` map to admin `BackupToFile`, `RestoreFromFile`, `VerifyBackupFile`, `ExportData`, `ImportData`; `ssdiskdb-server restore --path` is the offline restore.

## 2026-12-22 · Phase recount · office
- **Check:** counted the checkboxes in every `phases/phase-NN-*.md`. Phases 0–8 and 10 are fully ticked (1, 6, 7, 2, 11, 42, 21, 17, 2 and 3 steps); Phase 9 is 6/14 (9.7–9.14 open); Phases 11–17 have no ticked steps. Total 118 done of 196, matching STATUS. The release total (phases 0–11 and 14) is **142**, not the 143 STATUS had shown for several steps: the table rows themselves add up to 142 (Phase 14 has 9 steps, 14.0–14.8). STATUS now says 118 / 142.

## 2026-12-22 · Step 10.3 Runtimes (Check passed) · office
- **Check:** the user upgraded the office Deno to 2.9.9. `cd node-sdk && node scripts/test-runtimes.mjs` against `ssdiskdb-server` built from current source: node v20.19.4, bun 1.3.1 and deno 2.9.9 each passed the feature suite **14/14 over the canonical `ssdiskdb://` URI (gRPC) and 14/14 over `ssdiskdb+http://`**, and the REST examples (fetch, Basic and Bearer auth, wrong key and cross-site preflight refused, cross-protocol reads both ways). CI run #143 (`d64e19a`) passed every job; the new step "Node SDK 1.0 on Node, Bun and Deno against the Rust server" was green in Engine (Rust) on ubuntu-latest, macos-latest and windows-latest.
- **Changed:** this log, STATUS (Phase 10 3/3; blocker removed; Deno note) and the phase file. Code is in the entry below.
- **Notes for next session:** Phase 10 is complete, release progress 118/143. Back to **9.7 Maintenance** in Phase 9 (see the 9.6 entry for the admin RPCs it maps to).

## 2026-12-22 · Step 10.3 Runtimes (not ticked: Deno gRPC pending) · office
- **Changed:** `node-sdk/scripts/test-runtimes.mjs` (new; `npm run test:runtimes`): starts a disposable `ssdiskdb-server` (default `engine/target/debug`) on the 0.5 sample config (`conformance/corpus/sqlite/v0.5-config.sqlite`, server ID `app-a` with its known test key), then on each runtime runs `tests/runtimes/shared.mjs` (the feature suite `test/shared/suite.mjs` over the canonical `ssdiskdb://…@127.0.0.1:<grpc>/app-a` and over `ssdiskdb+http://`) and `tests/runtimes/rest.mjs` (the REST examples of `docs/content/protocols/rest-api.md` with plain fetch: Basic and Bearer auth, `/v1/kv` with TTL, `POST /v1/incrby` and `hset`, `GET /v1/get`, a wrong key refused, a cross-site preflight refused with no CORS header, then cross-protocol reads both ways with the SDK over gRPC). Node runs `dist/esm`, Bun and Deno run `mod.ts`. `.github/workflows/ci.yml`: the Engine job (ubuntu, macOS, windows) builds `ssdiskdb-server`, sets up Node 22, Bun and Deno v2.x and runs it; the 0.x job is renamed "Bun and Deno clients (0.x package and server)".
- **Check (partial):** Windows, `ssdiskdb-server` rebuilt from current source: node v20 feature suite 14/14 over gRPC and 14/14 over HTTP, REST examples all passed; bun 1.3.1 the same. deno 2.4.5: HTTP 14/14, gRPC fails with `ERR_NOT_IMPLEMENTED: http2.getDefaultSettings` (a Deno version limit, already in the office machine notes), so the REST script stops at its gRPC part.
- **Notes for next session:** confirm the Engine CI step is green on all three OSes (or `deno upgrade` to 2.9.9 and run `npm run test:runtimes`), then tick 10.3, update STATUS (Phase 10 3/3, 118/143) and go back to **9.7 Maintenance**. The ssdiskdb-dev Docker image has no Bun or Deno.

## 2026-12-22 · Step 10.2 New `connect()` · office
- **Changed:** `node-sdk/src/index.ts`: `parseConnectionString` now returns `transport`. `ssdiskdb://<key>@<host>/<server-id>` is gRPC: no port → `host:443` over TLS (system roots); loopback host (`localhost`, `127.x`, `[::1]`) with a port → plaintext; any other host with a port → TLS; `?tls=true|false` overrides, and any other query option is refused. Aliases: `ssdiskdb+grpc://` (plaintext unless `?tls=true`, as in 0.x), `ssdiskdb+http://` (new) and `ssdiskdb+https://` (HTTP transport). New `ConnectOptions.transport`, `redactConnectionString()`, `UPGRADE_GUIDE_URL`. `connect()` closes the client when the handshake fails and rethrows "Could not connect to SSDiskDB at <target> (<transport>[, TLS]): <reason>" with the API key removed. A gRPC connection that gets a plain HTTP status adds a hint (1.0 `ssdiskdb://` is gRPC on 8972; use that port or `ssdiskdb+http://`). `EMBEDDED_MODE_REMOVED` links to `https://ssdiskdb.js.org/guides/upgrade-to-1-0/#node-sdk`. Tests in `node-sdk/tests/client.test.js`; `node-sdk/README.md` and `CHANGELOG.md`. `docs/content/guides/upgrade-to-1.0.mdx`: new "Node.js applications" section (`#node-sdk`, before/after code and a 0.x → 1.0 URI table); the "connection strings do not change" line now says that holds for 0.x clients only.
- **Check:** `cd node-sdk && npm test`: **12/12** on Windows and in Linux Docker (`ssdiskdb-dev:f55dc52b481f`, Node 22, clean `npm ci`). The tests cover default gRPC with TLS on 443, direct endpoints (loopback plaintext, other hosts TLS, `?tls` overrides), the three legacy aliases, bad URIs with the key absent from errors, redaction, failed connections over gRPC and HTTP that name the target without the key, the HTTP-port hint and a real TLS attempt (`?tls=true`) against a local HTTP/2 server, and the embedded-mode error with the guide link. `deno check --node-modules-dir=none mod.ts` OK. Against the Docker 1.0 engine: `ssdiskdb://…@127.0.0.1:54022/saas` (gRPC), `ssdiskdb+http://…:54021` and `ssdiskdb+grpc://…:54022` all did set/get/pttl/del; a wrong key, and a gRPC URI on the HTTP port, were refused without leaking the key. `docs`: `npm run build` → 95 routes, SEO 0 errors, 3 warnings (unchanged).
- **Not covered:** a live TLS server on 443 with a trusted certificate (the unit tests check the target and the TLS choice; the local test checks that a TLS attempt is made). Browser integrations use REST and are not part of this package (the README says so).
- **Notes for next session:** Phase 10 is 2/3, release progress 117/143. Next is **10.3 Runtimes**: run the remote, Deno and Bun runtime tests against the Rust server with the canonical `ssdiskdb://` URI over gRPC, using `node-sdk`. The CI job "Bun and Deno clients" and `conformance/run.mjs` still use `legacy/node-0.x` and its 0.5 server. Then back to 9.7.

## 2026-12-22 · Step 10.1 Separate the client · office
- **CI:** run #129 (`918e1b2`) passed all 26 jobs, including the four new `Node SDK 1.0 client` jobs (ubuntu and windows, Node 20.19 and 22), Deno/JSR, and Bun and Deno clients. The Dependabot update for `/legacy/node-0.x/dashboard/ui` failed because that folder has no package.json (it already failed as `node-sdk/dashboard/ui`); `dependabot.yml` now watches `/dashboard/web`, where the UI lives.
- **Decision (user, 2026-12-22):** "I need a simple client-side SDK, no embedding, no dashboard". Phase 10 runs before 9.7–9.14; the 0.x code moves to `legacy/` (plan J-3: embedded Node mode is dropped; 0.x stays on npm with no new work).
- **Changed:** `node-sdk/` moved to `legacy/node-0.x/` (paths one level deeper fixed in its scripts, tests and `package.json`). New `node-sdk/`: `src/index.ts` (`connect`, `parseConnectionString`, `EMBEDDED_MODE_REMOVED`, an `SSDiskDB` class that only throws it), `src/http-client.ts` (`HttpSSDiskDBClient`: the 0.x `RemoteSSDiskDBClient` minus its local-dashboard members), `src/grpc/{client,value,proto-schema.generated}.ts` (dashboard, server and credential methods removed), `src/types.ts` (`SSDiskDBClient` and option/result types from 0.x `core/index.ts` and `metrics.ts`, without startDashboard/startGrpcServer/startRespServer/getAllKeys/getAllKeysPage/flush/setCredentials/getCredentials), `src/wire-json.ts`, `proto/`, scripts, `package.json` (`1.0.0-dev`, dependencies only `@grpc/grpc-js` and `@grpc/proto-loader`, no `bin`), tsconfig ×2, `deno.json`/`jsr.json` (`nodeModulesDir: "none"`), `mod.ts`, README, CHANGELOG, `tests/{client,package}.test.js`. Repointed to `legacy/node-0.x`: `.github/workflows/{ci,release,codeql,go-sdk}.yml`, `dependabot.yml` (also adds `/node-sdk`; `release.yml` and dependabot had a stale `sdk` path), `Dockerfile`, `.dockerignore`, `.gitattributes`, conformance scripts, engine test scripts, docs scripts and pages, `python-sdk/tests/test_unit.py`, `benchmarks/`, CLAUDE.md. CI gets a `node-client` job (ubuntu and windows, Node 20.19 and 22); the Deno/JSR job now checks `node-sdk`.
- **Check:** Linux Docker (`ssdiskdb-dev:f55dc52b481f`, Node 22, clean `npm ci`): proto sync and embedded-schema checks OK, typecheck and build OK, `npm test` **6/6** (incl. `npm pack --dry-run --json` holds only `dist/{cjs,esm}`, `proto/ssdiskdb.proto`, README, LICENSE, CHANGELOG, package.json, and `npm ls --all --omit=dev` has no level/classic-level/better-sqlite3/native build modules). `npm pack --dry-run` read by hand: 35 files, no server, dashboard, CLI, storage, `.node` or database files. `npm ls --omit=dev`: only `@grpc/grpc-js`, `@grpc/proto-loader` and their protobufjs tree. Windows: same 6/6, `deno check --node-modules-dir=none mod.ts` OK, and a smoke run of the built client against the Docker 1.0 engine passed over HTTP and gRPC (set/get with TTL, hset/hget, pttl, del). `legacy/node-0.x`: `npm run build && npm test` **287/287** and its sync-proto/embed-proto/export-openapi/check-proto checks OK after the move.
- **Not run:** `python-sdk/tests/test_unit.py` (no usable Python on this Windows PC, and the dev image has no venv; its only change is the catalog path, which exists). The new CI jobs run on the next push.
- **Notes for next session:** Phase 10 is 1/3, release progress 116/143. Next is **10.2 New `connect()`**: gRPC by default for `ssdiskdb://` in server runtimes (today `ssdiskdb://` still means HTTP, `ssdiskdb+grpc://` gRPC), TLS on 443 for public hostnames without a port, keep the old URI forms as aliases, redact keys in errors; the embedded-mode error already exists and needs the upgrade-guide link. Then 10.3, then back to 9.7. Conformance (`conformance/run.mjs`) still links the 0.x package as its JS client; 10.3 moves the runtime suites to the 1.0 client.

## 2026-12-22 · Step 9.6 Data commands · office
- **Changed:** `cli/cmd/ssdiskdb/data.go` (new: `db methods [--json]`, `db call <method> <JSON-array> [--yes]`, `ttl`, `expire <key> <ms>`, `persist`, each with `--path`, `--admin`, `--token-file`), `cli/cmd/ssdiskdb/main.go` (registers them instead of the placeholders), `cli/internal/engine/engine.go` (admin API client: loopback only, bearer token, `x-ssdiskdb-actor: cli:<user>`; finds `admin.token` from `--token-file`, `SSDISKDB_ENGINE_ADMIN_TOKEN_FILE`, `--path`, `SSDISKDB_DATA_DIR`, the native service home, then `/var/lib/ssdiskdb/data`; address from `--admin`, `SSDISKDB_ENGINE_ADMIN_ADDR` or `127.0.0.1:$SSDISKDB_ADMIN_PORT`/8973), `cli/internal/engine/pb/` (a byte-identical copy of the dashboard's generated admin client; `TestGeneratedClientMatchesDashboard` fails if they drift), `cli/go.mod`/`go.sum` (grpc 1.72.0, protobuf 1.36.6, as the dashboard), tests `cli/cmd/ssdiskdb/data_test.go` and `cli/internal/engine/engine_test.go`, and the check script `cli/test-data.sh`.
- **Design:** data commands call the engine admin API: `Catalog` (data operations only, maintenance ones hidden) and `CallUnscoped` (the whole keyspace, as the 0.5 CLI's local folder was). Output matches 0.5: methods as `category name [read|write] (requires --yes)`, `db call` results as 2-space JSON, `ttl`/`expire`/`persist` as plain values. Bad JSON, a non-array, an unknown method and a missing `--yes` are refused before any data call.
- **Check:** in Docker (`ssdiskdb-dev:f55dc52b481f`, Linux), `ssdiskdb-server` built from current source and the Go CLI from this tree: `bash cli/test-data.sh` started a throwaway engine and ran the 16 data cases taken verbatim from `test/cli/cli.sh` (db methods, --json, call set/get/hset, bad JSON, unknown method, del refused without --yes, expire, ttl ~60000, persist, ttl -1, ttl missing -2, del --yes ×2): **16 passed, 0 failed**. Windows: `go vet` and `go test -count=1 ./...` passed. golangci-lint v2.16 `GOOS=linux` on an LF copy: 0 issues.
- **Notes for next session:** Phase 9 is 6/14, release progress 115/143. Next is **9.7 Maintenance**: `info`, `usage`, `check [--repair]`, `compact`, `readonly` map to admin `Info`, `Usage`, `CheckIntegrity`, `Compact`, `SetReadOnly`; `repair` is `ssdiskdb-server repair --path <dir>` (offline, takes LevelDB's LOCK so it refuses a running database). Ports of `node-sdk/tests/cli-maintenance.test.js` tests 1–2 are the Check. The uncommitted dashboard chart fix (`dashboard/web/src/components/LineChart.*`) needs `npm run build:dashboard` in node-sdk before CI's embed check passes.

## 2026-12-22 · Step 9.5 Service on macOS and Windows (Check passed) · office
- **Context:** The user replaced `main` with the 1.0.0 work (force-push of `rust-1.0.0` to `main`, old `main` tagged `main-0.x-backup`) after pausing the automatic docs deploy. That push ran CI #120 (`22017f4`).
- **Check:** CI #120 `Native SSDiskDB services (macos-latest)`: `python cli/service/test-native.py --bundle BUNDLE` printed "darwin per-user service: install, health, stop/start, persistence and uninstall passed" (both LaunchAgent plists `plutil` OK), and the sudo `--daemon` step printed "darwin daemon: … passed" (both LaunchDaemon plists OK). `Native SSDiskDB services (windows-latest)` passed the same test. The test asserts `/healthz` and engine `/health`, setup and login, ports closed after stop, token and `dashboard.sqlite` kept after uninstall, plists/task removed, and idempotent uninstall.
- **Also fixed (CI #120 was red in four Go jobs):** `go-modules` never built `dashboard/web/dist`, so `//go:embed all:dist` failed `go vet` on all three OSes. `.github/workflows/ci.yml` now sets up Node and builds the UI for the dashboard module. That exposed the dashboard's golangci-lint, which had never run: fixed 24 errcheck (explicit `_ =` on Close/Rollback/Write/Serve; the two ignored `json.Unmarshal` fallbacks are commented), gofmt in `contract_test.go`, `time.Equal` in `auth.go`, and a `remoteRoute` helper in `roles.go`. ST1005 is excluded in `dashboard/.golangci.yml` because the capitalized errors are user-facing 0.5 wording. CLI: removed the unused pre-cobra `printHelp`, checked three ignored errors, and `go mod tidy` made cobra a direct requirement.
- **Changed:** `.github/workflows/ci.yml`, `cli/cmd/ssdiskdb/main.go`, `cli/go.mod`, `cli/service/service_linux.go`, `dashboard/.golangci.yml`, `dashboard/cmd/ssdiskdb-dashboard/main.go`, `dashboard/internal/{engine,server,store}/…` (13 files), this log, STATUS and the phase file.
- **Local checks:** golangci-lint v2.16.0 with `GOOS=linux` on LF copies (as on the Ubuntu runner): cli 0 issues, dashboard 0 issues. `go vet` for linux, darwin and windows passed in both modules; `go test -count=1 ./...` passed in both. Reproduced the dashboard CI failure with `dist/` removed and confirmed the new steps fix it. Same session, on `main` before these changes: `cargo fmt/clippy/test` (122 passed; needs the VS 2022 `CMAKE`/`CMAKE_GENERATOR` from the office machine note), node-sdk 287/287, contract checks, dashboard/web 87 passed, docs build (95 routes, SEO 0 errors), Python SDK against the Docker engine over HTTP.
- **Not run:** the Linux systemd container test (`cli/service/test-systemd.sh`); the only Linux service change is ignoring two cleanup errors. The CI fixes take effect on the next push.
- **Notes for next session:** Phase 9 is 5/14, release progress 114/143. Next is **9.6 Data commands**. Confirm the next CI run is green in the Go modules jobs.

## 2026-12-22 · Dashboard UI CI recheck · office
- **Check:** The reported embedded dashboard mismatch could not be reproduced at `f55dc52`, which matches the remote `rust-1.0.0` head. `npm run build:dashboard` regenerated the identical tracked assets. A clean Node 22 Linux Docker run of `npm ci`, `npm run typecheck`, `npm test`, `npm run build`, and `node scripts/embed-dashboard-ui.cjs --check` passed (87 tests passed, seven live-backend tests skipped by the UI-only suite).
- **Notes for next session:** No dashboard asset change was needed. Step 9.5 remains pending the native macOS CI check.

## 2026-12-22 · Step 9.5 Service on macOS and Windows (implementation, macOS check pending) · office
- **Changed:** `cli/service/native.go`, `service_windows.go`, `service_darwin.go`, platform stubs, the hidden Windows supervisor command and `cli/go.mod`/`go.sum`. Windows installs a per-user Task Scheduler sign-in task for both binaries, uses a job object to manage child process lifetime, and supports service start, stop, status, logs and uninstall. macOS supports launchd agents and system launchd daemons with an explicit non-root service account. Both use persistent state and logs. Added `cli/service/test-native.py` and the macOS/Windows native-services matrix in `.github/workflows/ci.yml`.
- **Check:** Rebuilt the Windows Rust server (`cargo build --locked -p ssdb-server`), React UI and Go dashboard and CLI. Windows `go test ./...`, `go vet ./...` and `python cli/service/test-native.py --bundle BUNDLE` passed using fresh native binaries and an isolated Task Scheduler entry. The test verified install/health, setup, status/logs, stop/start, login and token persistence, idempotent install, and uninstall with data preserved and task removed. Linux Docker CLI `go test ./...`, `go vet ./...` and build passed. macOS arm64 and amd64 CLI builds and vet passed.
- **Blocker:** The required native macOS LaunchAgent and LaunchDaemon runtime checks cannot run on this Windows host or in Linux Docker. The new CI job is ready to run when these changes reach the repository. Step 9.5 remains unchecked, and progress stays 113/143 until that check passes.

## 2026-12-22 · Step 9.4 Service on Linux · office
- **Changed:** `cli/cmd/ssdiskdb/main.go`, its command registration test, and `cli/service/` (Linux systemd implementation, other-platform stub, embedded server and dashboard units, and Docker integration check). The unit names are `ssdiskdb-server.service` and `ssdiskdb-dashboard.service`, matching plan G.7/G.8. Install creates a dedicated system user, protected state directory and engine configuration, enables both services and prints the initial dashboard setup link. Uninstall disables and removes the managed units while preserving state and configuration. The CLI routes status and journal logs to both units.
- **Check:** Windows `go test ./...` and `go vet ./...` passed. Docker built the final Linux CLI with `go test ./...`, `go vet ./...` and `CGO_ENABLED=0 go build`; `bash cli/service/test-systemd.sh ssdiskdb-systemd-check:9.4` passed in a disposable real systemd container. Both services were installed, enabled and healthy, ran as `ssdiskdb`, passed stop/start, status, logs and reinstall, and returned to health after an actual container restart. The dashboard account, engine admin token and configuration survived reboot. Both units were uninstalled twice successfully and the data remained.
- **Notes for next session:** Phase 9 is 4/14, release progress 113/143. Next is **9.5 Service on macOS and Windows**. The background dashboard from the previous session remains running separately.

## 2026-12-22 · Docker Linux build and validation · office
- **Changed:** `dashboard/test-ui.py` and `engine/crates/ssdb-server/tests-resp-transports.py` now use distinct executable/data paths and plain engine startup logs for Linux integration tests.
- **Build:** Docker Linux development image `ssdiskdb-dev:f55dc52b481f` built the Rust server, Go dashboard and CLI, embedded React UI and legacy Node SDK using the tracked source and pinned storage submodules.
- **Check:** `cargo test --workspace --locked` passed 122 tests (one MinIO test ignored); dashboard and CLI `go test ./...` and `go vet ./...`, Go SDK tests, protocol contract check, React typecheck and 87 unit tests, and Node SDK 287/287 passed. `node conformance/run.mjs` passed all ten Node, Python, Go, Bun and Deno suites against the Rust server after using the expected test API key prefix. `python3 dashboard/test-ui.py` passed all seven live UI tests. `SSDB_TEST_LARGE_BACKUP=1 python3 dashboard/test-ui.py` verified a 1 GiB backup round-trip at 45,244,416 bytes peak dashboard RSS. `python3 dashboard/test-remote.py` and `python3 engine/crates/ssdb-server/tests-resp-transports.py` passed, including remote/admin isolation and TLS/mTLS. The Go CLI start, health, status and stop sequence passed on Linux.
- **Limits:** The pinned MinIO image could not be pulled from Docker Hub or Quay and the archived binary download returned HTTP 410. Real MinIO integration remains unverified in this session. The local object-storage fixture passed.
- **Notes for next session:** The Docker dashboard is running at `http://127.0.0.1:8970` with its own test volume. Phase 9.3 was rechecked; no new implementation step was completed. Next step is **9.4 Service on Linux**.

## 2026-12-21 · Step 8.2 Connect page for two listeners · home
- **Changed:** dashboard/web Connect address generation and tests, including separate dashboard, HTTP engine, gRPC, and RESP addresses.
- **Check:** `npm test` in `dashboard/web` passed with 87 tests passed and 7 skipped. The Connect page test verifies the dashboard address on 8970 is separate from the engine HTTP address on 8971 and gRPC on 8972.
- **Notes for next session:** Phase 8 is complete. Next is Phase 9.1 Go CLI skeleton.

## 2026-12-21 · Step 8.1 UI moves · home
- **Changed:** dashboard/web UI source and embedded assets, Go web handler tests, and the moved Connect-page address expectation.
- **Check:** `npm run build:dashboard`, `npm run test:dashboard`, `node scripts/embed-dashboard-ui.cjs --check`, and `go test ./...` passed. The Go server embeds and serves the built React UI. Dashboard tests passed 87 with 7 skipped.
- **Notes for next session:** Phase 8.2 Connect page for two listeners.

## 2026-12-21 · Step 7.16 Manual walkthrough · home
- **Changed:** No code changes needed; rebuilt `engine/target/debug/ssdiskdb-server.exe`
  with `cargo build -p ssdb-server --offline` so local engine binary matches
  `admin.rs` (2026-12-21).
- **Check:** End-to-end 10-section live walkthrough through Vite (`http://127.0.0.1:5173/`)
  → Go dashboard (`127.0.0.1:8970`) → rebuilt Rust engine (`8971/8972/8973`) passed
  all sections: SPA HTML, login/cookie flags/session, subaccounts & role matrix
  (junior/senior/admin), overview/stats (`performance` + `latencyHistogram` +
  `interval`)/ratelimits, keys CRUD across 6 types + pagination/search/TTL/delete,
  operations catalog (94 ops) + `dbsize` + junior write block, Pub/Sub channels +
  live SSE + publish, storage usage/health/cache/leveldb + maintenance
  (`check`/`clear-cache`/`compact`), backups list/create/download/409 conflict/delete,
  allowed servers CRUD/toggle-block/reissue-key/key masking, and Connect
  listeners/`canEdit`/public address save & reset.
- **Notes for next session:** Interactive browser click-through subagent was
  canceled by the user, so 7.16 was completed via live HTTP/SSE/Vitest walkthrough
  covering every page and checklist item in `docs/DASHBOARD_FEATURE_AUDIT.md`
  (pre-0.5 historical gaps such as cluster/replication controls remain in Phase 15).
  Phase 7 is complete (17 / 17). Next: Phase 8, step **8.1 UI moves**.

## 2026-12-21 · Step 7.15 Contract tests · home
- **Changed:** `dashboard/scripts/extract-routes.mjs`,
  `dashboard/internal/server/testdata/ui-routes.json`, and
  `dashboard/internal/server/contract_test.go`.
- **Check:** `node dashboard/scripts/extract-routes.mjs` → wrote 22 routes from
  `node-sdk/dashboard/ui/src/test/server.ts` test consumers.
  `go test -C dashboard -v -run TestUIContractRoutesAgainstGo ./internal/server` → passed (`0.18s`).
  `go vet -C dashboard ./...` → passed.
  Full UI vitest suite (`node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1`) → passed (`82/82`, 10 files passed, `GoBackend.test.tsx` skipped without live env).
  Full live `dashboard/test-ui.py` (after rebuilding `ssdiskdb-server.exe`) → passed
  (`check_accounts`, `check_backup` including 409 conflicts, `check_pubsub`,
  `check_connect`, and `7/7` live `GoBackend.test.tsx` tests).
- **Notes for next session:** Proceeded directly to 7.16 in the same session.

## 2026-12-21 · Step 7.14 Routes: Connect · home
- **Changed:** `dashboard/internal/server/connection.go`,
  `dashboard/internal/server/connection_test.go`,
  `dashboard/internal/server/local.go`,
  `dashboard/cmd/ssdiskdb-dashboard/main.go`,
  `dashboard/check_connect.py`, `dashboard/test-ui.py`, and
  `node-sdk/dashboard/ui/src/pages/GoBackend.test.tsx`.
  Implemented `GET|PUT /api/connection` (engine listener mapping, URL/host/port
  validation, SQLite `settings.connection` persistence, `canEdit` and certificate
  summary/coverage) and `POST|DELETE /api/connection/tls` (loopback/HTTPS guard,
  PEM/key-pair validation, engine `SetTlsCertificate`/`ClearTlsCertificate` RPCs,
  atomic `<dataDir>/tls/{cert.pem,key.pem}` storage, and startup loading via
  `server.LoadDashboardTLS`).
- **Check:** `go test -C dashboard ./...` and `go vet -C dashboard ./...` → passed.
  `node node_modules/vitest/vitest.mjs run --pool=threads --maxWorkers=1 Connect.test.tsx` → passed (1/1).
  Live disposable Go + Rust check (`dashboard/check_connect.py` + `GoBackend.test.tsx -t "Connect loads engine listeners"`) → passed.
  Note: full `dashboard/test-ui.py` stopped in `check_backup.py` line 49 (`502` instead of `409` on duplicate upload) because this machine's prebuilt `engine/target/debug/ssdiskdb-server.exe` (2026-12-20) is older than `admin.rs` (2026-12-21) and was in use by the background dev daemon.
- **Notes for next session:** Next is 7.15 Contract tests. Rebuild `ssdiskdb-server.exe` when no daemon holds a lock on it before re-running the full `dashboard/test-ui.py` (including `check_backup.py`).

## 2026-12-21 · Step 7.13 Routes: Pub/Sub · office
- **Changed:** Verified the in-tree Pub/Sub implementation (no code edits
  needed): `dashboard/internal/server/pubsub.go`, `pubsub_test.go`, `auth.go`,
  `local.go`, `dashboard/go.mod`, `dashboard/check_pubsub.py`,
  `dashboard/test-ui.py`, `dashboard/internal/engine/pb/admin.pb.go`,
  `proto/ssdiskdb/v1/admin.proto`, `engine/crates/ssdb-core/src/pubsub.rs`,
  `engine/crates/ssdb-server/src/admin.rs`, and
  `node-sdk/dashboard/ui/src/pages/GoBackend.test.tsx`.
- **Check:** `go test -C dashboard ./...` and `go vet -C dashboard ./...` → passed.
  `node node-sdk/scripts/check-proto.cjs` → passed (`data.proto: 26 RPCs`,
  `admin.proto: 39 RPCs`).
  `$env:NO_COLOR="1"; <managed-python> dashboard/test-ui.py` → passed
  (backup routes, `check_pubsub` SSE pattern/counts/validation/disconnect, and
  all 6 live React tests in `GoBackend.test.tsx`, including Pub/Sub publishing
  and receiving via SSE).
- **Notes for next session:** Next is 7.14 Routes: Connect. Set `NO_COLOR=1`
  when running `dashboard/test-ui.py` so `tracing_subscriber` does not emit
  ANSI escapes into the piped engine startup line parsed by
  `tests-resp-transports.py`. Note: `cargo test -p ssdb-core pubsub --offline`
  was not re-run in this sandboxed shell because CMake could not locate the
  VS 2022 Build Tools instance; the existing `engine/target/debug/ssdiskdb-server.exe`
  was already built after the `pubsub.rs` and `admin.rs` edits and passed the
  live acceptance suite.

## 2026-12-21 · Step 7.12 Routes: backups · office
- **Changed:** dashboard backup handlers, engine client, generated admin.pb.go,
  dashboard main, check_backup.py, check_accounts.py and test-ui.py;
  Node UI GoBackend.test.tsx, admin.proto, Rust admin.rs and object_storage.rs.
  Made remote downloads stream directly without creating local copies,
  mapped invalid transfers and duplicate/missing files to HTTP errors, bounded
  gRPC receive windows, and set a 32 MiB default Go runtime soft memory
  limit (GOMEMLIMIT overrides it).
- **Check:** PowerShell with SSDB_TEST_LARGE_BACKUP=1 and the managed Python
  ran dashboard/test-ui.py successfully. Verified SHA-256 equality for
  1,073,758,242 bytes uploaded and downloaded, with dashboard peak RSS
  95,264,768 bytes (<100 MB). The separate normal test-ui.py run passed
  backup management, remote-object fixture, role checks and all five live
  React tests. dashboard go test ./..., go vet ./..., Rust server build,
  Node scripts/check-proto.cjs and npm test (287/287) passed.
- **Notes for next session:** 7.13 Routes: Pub/Sub. Large-transfer checks
  run separately from account password hashing and UI acceptance. The new
  optional DownloadBackup place field defaults to local for older callers.

## 2026-12-20 · Step 7.11 Routes: storage · home
- **Changed:** storage.go, maintenance and rate limit routes, GoBackend.test.tsx. **Check:** python dashboard/test-ui.py passed four live page tests including Storage and integrity checks.
- **Next:** 7.12 Routes: backups.

## 2026-12-20 · Step 7.10 Routes: servers and accounts · home
- **Changed:** servers and subaccounts HTTP handlers and check_accounts.py. **Check:** dashboard go test ./... and python dashboard/test-ui.py passed with all three roles, key masking and subaccount session revocation.
- **Next:** 7.11 Routes: storage.

## 2026-12-20 · Step 7.9 Routes: keys · home
- **Changed:** local Keys, TTL, delete and flush routes, and GoBackend.test.tsx. **Check:** python dashboard/test-ui.py passed all three live React tests. Node 20 npm test passed 283 with 4 skipped.
- **Next:** 7.10 Routes: servers and accounts.

## 2026-12-20 · Step 7.8 Routes: overview · home
- **Changed:** Go overview, stats, catalog, operations and interval metrics, React performance panel and live test harness. **Check:** dashboard go test ./... and python dashboard/test-ui.py passed. React Overview and Operations used the Go service and a disposable Rust engine.
- **Next:** 7.9 Routes: keys.

## 2026-12-20 · Step 7.7 Engine client · home
- **Changed:** generated Go admin bindings, engine client, config and dashboard startup. **Check:** dashboard go test ./... and python dashboard/test-remote.py passed, including fake and real authenticated Stats RPCs.
- **Next:** 7.8 Routes: overview.

## 2026-12-20 · Step 7.6 Roles and audit · home
- **Changed:** roles.go, roles_test.go, local and remote authentication. **Check:** dashboard go test ./... passed including role matrix for every planned API route.
- **Next:** 7.7 Engine client.

## 2026-12-20 · Step 7.5a Remote sign-in · home
- **Changed:** dashboard module, remote sessions, SDK-backed data routes and remote integration test. **Check:** python dashboard/test-remote.py passed against a disposable Rust engine with two isolated namespaces.
- **Next:** 7.6 Roles and audit.

## 2026-12-20 - Step 7.5 Local sign-in - home
- **Changed:** dashboard/internal/server/auth.go, auth_test.go, server.go and dashboard/cmd/ssdiskdb-dashboard/main.go.
- **Check:** dashboard go test ./... passed. Covered first-run setup, restart, login, cookie attributes, session expiry, logout, and per-IP throttling through the 15-minute boundary.
- **Next:** 7.5a Remote sign-in. Browser UI integration is pending. No background dashboard started.

## 2026-12-20 - Step 7.4 Passwords - home
- **Changed:** dashboard/internal/store/password.go and password_test.go, dashboard/go.mod and go.sum.
- **Check:** dashboard go test ./... passed. All three imported corpus accounts authenticated twice with the correct roles. Incorrect passwords were refused and the junior credential upgraded to scrypt.
- **Next:** 7.5 HTTP sign-in. Only the health route is currently served.

## 2026-12-20 · Step 6.21 Offline mode · home
- **Changed:** server offline command handling, exact LevelDB LOCK acquisition for repair, pre-verification and offline restore, tests-offline.py.
- **Check:** cargo build --manifest-path engine/Cargo.toml -p ssdb-server --offline and python engine/crates/ssdb-server/tests-offline.py passed. Repaired a disposable 0.5 corpus after removing CURRENT and MANIFEST; raw Node dump was byte-identical. Plain and encrypted restores matched primary and valid derived rows, omitting six stale TTL index rows. Wrong passphrase and repair/restore of an open folder were refused.
- **Final regression:** completed remaining RESP stream trimming/deletion, ZRANDMEMBER and LPOS options, and gated direct collection edits/copy against read-only and restore activity. Cargo core/server/storage tests, all 24 original Redis tests, extended collection tests, TLS/mTLS, Bun and cross-transport checks passed. All ten conformance suites passed again after the final changes; the admin backup download check also passed.
- **Notes for next session:** Phase 6 is complete (21/21), with required benchmark parity follow-up 14.0. Next Phase 7.4 Passwords.

## 2026-12-20 · Step 6.20 Benchmarks · home
- **Changed:** benchmarks runner, common gRPC workload, process sampler, raw results and human-readable report; optional LevelDB Bloom filter/block cache options; authenticated Stats performance samples.
- **Check:** five complete paired release benchmark variants, 60 measurement rows, zero correctness errors and restart recovery verified. 29/36 comparisons met Node throughput. All 24 cache-enabled comparisons exceeded Node; seven cache-disabled comparisons were slower. Added required performance-parity fix step 14.0 before packaging, as 6.20 permits.
- **Check:** private Stats sample against the release binary reported process CPU, RAM, I/O and 121 monotonic latency buckets that advanced after writes/reads. Windows reports process transfer I/O (including network); Linux reports storage I/O.
- **Notes for next session:** Phase 6.21 offline repair/restore. Dashboard 7.7 should use loopback admin 8973 and consume Stats.performance with interval deltas.

## 2026-12-20 · Step 6.19 Conformance: every language · home
- **Changed:** no additional code required after the 6.18 fixes.
- **Check:** python engine/crates/ssdb-server/tests-conformance.py passed all ten unchanged conformance suites (Node, Python, Go, Bun, Deno and shared). Standalone totals: Node 41/41, Python 38/38, Go 38/38, Bun 39/39, Deno 41/41. Node 0.5 npm test under Node 20.20.2 passed 283, skipped 4, zero failures.
- **Notes for next session:** compare production-release Rust with Node 0.5 in 6.20 and record actual throughput, latency and resource samples.

## 2026-12-20 · Step 6.18 Conformance: Node suites · home
- **Changed:** dispatch.rs defaults undefined XRANGE bounds to -/+; tests-conformance.py runs the original conformance runner with two disposable server registrations.
- **Check:** python engine/crates/ssdb-server/tests-conformance.py node,shared passed Node 41/41 and all shared Node feature groups (gRPC, HTTP, auth, Redis, ioredis). The original tests were not modified.
- **Notes for next session:** run the entire conformance runner against Rust in 6.19.

## 2026-12-20 · Step 6.17 RESP, part 3 · home
- **Changed:** Rust RESP collections, SCAN cursors, Pub/Sub, transactions and blocking operations, TLS/mTLS, core list editing and record fingerprints; test fixture adapter and cross-transport tests.
- **Check:** node --require ./engine/crates/ssdb-server/tests-redis-preload.cjs --test --test-concurrency=1 node-sdk/tests/redis-compat.test.js node-sdk/tests/redis-client.test.js passed all 24 original tests. tests-resp-transports.py passed Bun RedisClient, scoped reads and writes across REST/gRPC/RESP, namespace isolation, TLS and mTLS.
- **Notes for next session:** conformance (6.18). The original suites used a temporary Rust engine fixture with trusted admin calls in place of their embedded Node fixture; assertions unchanged.

## 2026-12-19 · Step 6.16 RESP, part 2 · home
- **Changed:** RESP strings, keys, TTL and hash command translations; core copy_key reuses the rename batch, preserving records and TTL. Added tests-resp-data.cjs.
- **Check:** SSDB_TEST_RESP_DATA=1 python engine/crates/ssdb-server/tests-resp.py passed. Relevant redis-compat assertions for strings, TTL and hashes ran against Rust in RESP2 and RESP3, plus copy and conditional writes.
- **Notes for next session:** collections, SCAN, Pub/Sub, transactions and TLS are next. Full original Redis suites remain the 6.17 gate.

## 2026-12-19 · Step 6.15 RESP, part 1 · home
- **Changed:** server RESP connection parser, reply writer, core connection/authentication commands, optional listener and tests-resp.py.
- **Check:** tests-resp.py passed with redis-cli 8.12.2 PING and HELLO 3, fragmented frames, pipelining, CLIENT and Node redis RESP2/RESP3 connections.
- **Notes for next session:** implement commands in 6.16. Portable redis-cli is in engine/target/redis-cli-portable (ignored).

## 2026-12-19 · Plan change: discovery, one dashboard, CLI 2.0 · home
- **Changed:** spec sections 3.7 (one dashboard), 3.8 (discovery and
  auto-bootstrap), 6 (CLI 2.0); Phase 15 rewritten (16 → 21 steps); new
  `phase-17-cli.md` (10 steps); plan K-2, K-5, K-6, K-7; STATUS.md and
  README phase order.
- **Check:** none (plan change, no code).
- **Notes for next session:** no change to the 1.0 path.

## 2026-12-19 · Step 6.14 0.x CLI compatibility · home
- **Changed:** server control.rs, auth.rs, lib.rs, Cargo dependency and tests-control.py.
- **Check:** Node 20.20.2 shipping CLI db call set/get and health against a disposable Rust server passed. Missing token returned HTTP 403; endpoint was removed on graceful shutdown.
- **Notes for next session:** next is RESP connection protocol, step 6.15.

## 2026-12-19 · Step 6.13 Admin listener, part 2 · home
- **Changed:** engine admin service, backup manager and file inspection, server registry, TLS configuration and admin integration check.
- **Check:** cargo build --manifest-path engine/Cargo.toml -p ssdb-server --offline and python engine/crates/ssdb-server/tests-admin.py passed. Node verified the streamed backup, including checksum, content and one record. Upload, registry changes and shutdown also passed.
- **Notes for next session:** complete the loopback CLI control channel (6.14). Dashboard admin listener port is 8973; public gRPC is 8972.

## 2026-12-19 · Plan change: roadmap after 1.0 · home
- **Changed:** new spec `docs/superpowers/specs/2026-12-19-all-in-one-cluster-backups.md`;
  plan section K (and removed the stray `no` line under E); Phase 12
  rewritten (5 → 9 modules); new `phase-15-cluster.md` (16 steps) and
  `phase-16-backups.md` (8 steps); STATUS.md table and roadmap note;
  README phase order.
- **Check:** none (plan change, no code).
- **Notes for next session:** no change to the 1.0 path. Open decisions in
  the spec, section 5.

## 2026-12-18 · Step 6.12 Admin listener, part 1 · home
- **Changed:** ssdb-server admin.rs, build.rs, config.rs, lifecycle and tests-admin.py.
- **Check:** grpcurl called all 15 part-one admin RPCs against loopback, confirmed token auth, read-only and confirmation checks; private token restricted to engine account on Windows.
- **Notes for next session:** Continue 6.13 Admin listener, part 2.

## 2026-12-18 · Step 6.11 gRPC Call and StreamScan · home
- **Changed:** ssdb-server grpc.rs, TLS startup, tests-runtime.py, ingress.go, tests-ingress.py and tests-ingress.cjs.
- **Check:** Bun and Deno 14/14 feature groups each on gRPC and HTTP; Deno used current shipping source via temporary import map because published JSR 0.5.0 omits protobuf schema and rateLimit. TLS ingress on loopback port 443 passed Node typed and generic gRPC stream plus REST same namespace.
- **Notes for next session:** Continue 6.12 Admin listener, part 1.

## 2026-12-18 · Step 6.10 gRPC typed RPCs · home
- **Changed:** ssdb-server build.rs, grpc.rs, lib.rs, tests-grpc.cjs and tests-grpc.py, Cargo files.
- **Check:** Node 20 remote-client typed RPC scenarios passed against Rust: values, auth, batch limits, namespace isolation, persistent stub and page cursors.
- **Notes for next session:** Continue 6.11 gRPC Call and StreamScan.

## 2026-12-18 · Step 6.9 HTTPS · home
- **Changed:** ssdb-server rustls HTTPS listener, config validation, tests-https.py, Cargo files.
- **Check:** tests-https.py passed engine-specific equivalents: HTTPS health, auth, RPC, REST, certificate trust and half-TLS refusal. Dashboard cookies and gRPC TLS are checked in their own phases.
- **Notes for next session:** Continue 6.10 gRPC typed RPCs.

## 2026-12-18 · Step 6.8 Errors · home
- **Changed:** ssdb-server src/errors.rs, rest.rs, http.rs, tests-errors.py.
- **Check:** tests-errors.py ran 23 HTTP error cases against fresh Node 20 and Rust servers; status, content type and exact body matched, including read-only and 16 MiB limit.
- **Notes for next session:** Continue 6.9 HTTPS.

## 2026-12-18 · Step 6.7 REST /v1 · home
- **Changed:** ssdb-server REST module, HTTP routes, config, Cargo files.
- **Check:** Unmodified test/cli/http.sh copied into disposable fixture: 27 passed. Curl CORS allowed and denied browser preflight passed.
- **Notes for next session:** Continue 6.8 Errors.

## 2026-12-19 · Step 6.6 HTTP RPC · home
- **Changed:** ssdb-core dispatch, UTF-16 wire values and string operations; ssdb-server RPC, HTTP routing, tests-python.py.
- **Check:** Python SDK integration suite against temporary Rust LevelDB: 37 passed after correcting unpaired UTF-16 string value round-trips.
- **Notes for next session:** Continue 6.7 REST /v1.

## 2026-12-19 · Step 6.5 Health and metrics · home
- **Changed:** ssdb-server src/http.rs, config.rs, lib.rs, Cargo files.
- **Check:** Built executable curl health returned 200; metrics returned 401 without token or wrong token and 200 with configured bearer token. Server tests passed.
- **Notes for next session:** Continue 6.6 HTTP RPC.

## 2026-12-18 · Step 6.4 Wire format · home
- **Changed:** ssdb-server src/wire.rs, lib.rs.
- **Check:** cargo test -p ssdb-server passed Node-generated wire golden round-trips using the byte-preserving core codec.
- **Notes for next session:** Continue 6.5 Health and metrics.

## 2026-12-18 · Step 6.3 Catalog and scoping · home
- **Changed:** ssdb-server catalog.json, generator, catalog.rs, scope.rs, lib.rs; ssdb-core scoped page and flush methods.
- **Check:** Node catalog generator --check and cargo test -p ssdb-server passed. 95 public names verified against OpenAPI, 17 admin names from private Node catalog; scoped page and flush isolation.
- **Notes for next session:** Continue 6.4 Wire format.

## 2026-12-18 · Step 6.2 Auth store · home
- **Changed:** ssdb-server src/auth.rs, lib.rs, Cargo files.
- **Check:** cargo test -p ssdb-server passed corpus-copy auth, blocked identity, wrong key, IP fallback, WAL, timeout, future-version rejection and restart.
- **Notes for next session:** Continue 6.3 Catalog and scoping.

## 2026-12-18 · Step 6.1 Server skeleton · home
- **Changed:** ssdb-server Cargo.toml, src/config.rs, lib.rs, main.rs, Cargo.lock.
- **Check:** cargo test -p ssdb-server passed precedence and lifecycle tests; built executable started and stopped twice via Ctrl-Break on the same temporary folder.
- **Notes for next session:** Continue 6.2 Auth store.

## 2026-12-18 · Step 5.42 Differential at scale · home
- **Changed:** ssdb-compat README, Cargo.toml and differential runner,
  ssdb-core src/{geo,lib}.rs, Phase 5 checklist and tracker totals.
- **Check:** `differential.exe 100000 1 <seed>` for seeds 1 through 10
  (debug for seed 1, release for 2–10), Node 20 and two fresh LevelDB
  folders per seed. All 95 operations per seed, 1,000,000 operations total,
  zero differences. All ten raw dumps matched, including derived rows.
  Latency values were checked independently for valid distributions.
  `cargo test --workspace --no-fail-fast --quiet -j 2` passed 116 tests
  with the MinIO test run separately in 5.39. The additional geodist
  rounding regression passed. Workspace formatting and strict Clippy for
  ssdb-core and ssdb-compat passed.
- **Notes for next session:** Phase 5 complete. Continue 6.1 Server skeleton.
  Use G.9 for real performance measurements. Differential parity is a
  correctness check. Large encrypted backups and imports currently use
  memory proportional to input size.

## 2026-12-18 · Step 5.41 Differential harness, Rust side · home
- **Changed:** ssdb-compat src/differential.rs and Cargo.toml, ssdb-core operation aliases, random sampling, metrics accounting, geo.rs, tests/common/mod.rs, Cargo files.
- **Check:** `differential.exe 10000 1` with Node 20 passed. All 95 operations, 27 final rows, zero differences. Replaced platform trig functions with libm after four last-place geodist differences.
- **Notes for next session:** 5.42 next. Compare latency counts and validate percentile order independently of wall-clock timings.

## 2026-12-18 · Step 5.40 Differential harness, Node side · home
- **Changed:** ssdb-compat/node-driver.cjs and node-driver.test.cjs.
- **Check:** `node node-driver.test.cjs` passed using Node 20. Eight responses, 95 data operations, TTL, binary values, admin rejection and raw dump.
- **Notes for next session:** Continue 5.41 using the fixed clock and the $catalog and $dump controls.

## 2026-12-18 · Step 5.39 Object storage · home
- **Changed:** ssdb-core src/{object_storage,backup_manager}.rs, tests/minio.ps1, Cargo files.
- **Check:** `cargo test -p ssdb-core --lib object_storage_minio -- --ignored` passed in a disposable local Linux container (QEMU, MinIO RELEASE.2025-09-07T16-13-09Z). Also passed Node SigV4 and loopback tests.
- **Notes for next session:** 5.40 next. Home lacks Docker. The office can rerun with tests/minio.ps1.

## 2026-12-18 · Step 5.38 Backup manager · home
- **Changed:** ssdb-core src/{backup_manager,lib}.rs.
- **Check:** `cargo test -p ssdb-core --lib backup_manager` passed. Confirmed due checks, restart state, validation, retention and preservation of storage settings.
- **Notes for next session:** Continue 5.39 Object storage.

## 2026-12-18 · Step 5.37 Export and import · home
- **Changed:** ssdb-core src/{exchange,lib}.rs.
- **Check:** `cargo test -p ssdb-core --lib exchange_node` passed. With SSDB_TEST_NODE20, Node to Rust to Node JSON Lines matched exactly. Invalid replace left data intact.
- **Notes for next session:** Continue 5.38 Backup manager.

## 2026-12-18 · Step 5.36 Restore · home
- **Changed:** ssdb-core src/{restore,core,metrics,lib}.rs and tests/golden/{make-restore-omitted.cjs,restore-omitted.json}.
- **Check:** `cargo test -p ssdb-core --lib restore_corpus` passed. All three backups matched all 227 rows of a Node restore. The original 233-row dump has six obsolete rate-limit TTL rows that neither engine rebuilds. Tested expiry and preflight failure.
- **Notes for next session:** Continue 5.37 Export and import.

## 2026-12-18 · Step 5.35 Backup encryption · home
- **Changed:** ssdb-core src/backup.rs and Cargo files.
- **Check:** `cargo test -p ssdb-core --lib backup_encryption` passed. Node 22 decrypted a Rust file. Rust matched encrypted and plain Node records and rejected a wrong raw key. Encrypted bodies currently buffer in memory.
- **Notes for next session:** Continue 5.36 Restore.

## 2026-12-18 · Step 5.34 Backup writer · home
- **Changed:** ssdb-core src/{backup,lib}.rs and Cargo files.
- **Check:** `cargo test -p ssdb-core --lib backup_writer` passed. SSDB_TEST_NODE set to Node 22. Node verifyBackup accepted gzip and plain Rust files.
- **Notes for next session:** Continue 5.35 Backup encryption.

## 2026-12-18 · Step 5.33 Old folders · home
- **Changed:** ssdb-core src/{format,core,lib}.rs, ssdb-storage directory access and Cargo files.
- **Check:** `cargo test -p ssdb-core --lib format_gate` passed. Checked a copied 0.5 corpus and missing LevelDB and SQLite markers.
- **Notes for next session:** Continue 5.34 Backup writer.

## 2026-12-18 · Step 5.32 Storage modes · home
- **Changed:** ssdb-core src/{modes,core,lib,cache,transaction,metrics,stats,integrity}.rs and LevelDB FFI/wrapper.
- **Check:** `cargo test -p ssdb-core --lib modes` passed. Sync writes, read-only queue rejection, low-space health and reopen with Bloom off/on/off passed.
- **Notes for next session:** Continue 5.33 Old folders.

## 2026-12-18 · Step 5.31 Integrity · home
- **Changed:** ssdb-core src/{integrity,lib,stats}.rs.
- **Check:** `cargo test -p ssdb-core --lib integrity` passed. Verified four repairs, preservation of primary bytes and corrupt record reporting.
- **Notes for next session:** Continue 5.32 Storage modes.

## 2026-12-18 · Step 5.30 Stats and info · home
- **Changed:** ssdb-core src/{stats,core,rate_limit,lib}.rs, Cargo.toml and lockfile.
- **Check:** `cargo test -p ssdb-core --lib stats` passed. Checked live counters, health, TTL, namespace usage and truncation.
- **Notes for next session:** Continue 5.31 Integrity.

## 2026-12-18 · Step 5.29 Metrics · home
- **Changed:** ssdb-core src/metrics.rs, catalog methods, ssdb-macros, Cargo files and tests/golden/{metrics.txt,make-metrics.cjs}.
- **Check:** `cargo test -p ssdb-core --lib metrics` passed. Matched Node exposition and checked nested calls and errors.
- **Notes for next session:** Continue 5.30 Stats and info.

## 2026-12-18 · Step 5.28 Pub/Sub · home
- **Changed:** ssdb-core src/{pubsub,core,lib}.rs.
- **Check:** `cargo test -p ssdb-core --lib pubsub` passed. Verified direct and pattern deliveries, duplicate listeners, ordering and removal.
- **Notes for next session:** Continue 5.29 Metrics.

## 2026-12-18 · Step 5.27 Cache, part 2 · home
- **Changed:** ssdb-core src/cache.rs.
- **Check:** `cargo test -p ssdb-core --lib cache` passed. Four tests including 32 concurrent readers, negative expiry and warm-up.
- **Notes for next session:** Continue 5.28 Pub/Sub.

## 2026-12-18 · Performance roadmap · home
- **Changed:** Plan G.9, STATUS and phases 5–8, 10, 11 and 14.
- **Check:** Mapped dashboard metrics, real-load checks and compatibility
  requirements to existing steps. No step count changes.
- **Notes for next session:** Continue 5.27. Keep per-element storage post-1.0.

## 2026-12-18 · Step 5.26 Cache, part 1 · home
- **Changed:** ssdb-core src/{cache,lib,core,atomic,list,multi,set,zset}.rs.
- **Check:** `cargo test -p ssdb-core --lib cache` passed. LRU, LFU, byte and entry bounds, expiry and invalidation passed.
- **Notes for next session:** Continue 5.27 Cache, part 2.

## 2026-12-18 · Step 5.25 MULTI/EXEC · home
- **Changed:** ssdb-core src/{transaction,core,lib}.rs.
- **Check:** `cargo test -p ssdb-core --lib transaction` passed. Covered WATCH aborts, immediate reads, discard, queue order and partial failure.
- **Notes for next session:** Continue 5.26 Cache, part 1.

## 2026-12-18 · Step 5.24 rateLimit · home
- **Changed:** ssdb-core src/{core,lib,rate_limit}.rs, tests/common/mod.rs,
  tests/core_rate_limit.rs and tests/golden/{make-core-rate-limit.cjs,core-rate-limit.json}.
  Added locked GCRA updates, TTL records and local activity reporting.
- **Check:** `cargo test -p ssdb-core --lib --test core_rate_limit rate_limit`
  passed all three tests. Matched 60 Node steps and 31 raw records, admitted
  7 of 64 concurrent requests and verified refusal history eviction.
- **Notes for next session:** Continue 5.25 MULTI/EXEC. Generated fixtures
  with Node 20.20.2 from nvm on Windows 10.

## 2026-12-18 · Connection and transport plan update · office
- **Changed:** architecture plan G.2/G.3, STATUS.md and phases 6, 10, 11
  and 14. All backend SDKs default to gRPC behind one canonical SSDiskDB
  URI; public REST serves browser/HTTP clients, and standard Redis libraries
  connect to the separate RESP listener. The new Rust and Java libraries
  implement gRPC; existing HTTP compatibility remains for Node, Python and Go.
- **Check:** Reviewed the existing protocol contracts, URI parser, and
  phase dependencies. Planned TLS on public ingress port 443 so the canonical
  URI needs no port suffix, preserving internal listener ports. Added checks
  for cross-protocol namespace access, auth, browser REST and SDK packaging.
- **Notes for next session:** Continue 5.24 rateLimit. Do not include real
  credentials in examples or diagnostics. Transport work remains in its
  scheduled phases.

## 2026-12-18 · SDK roadmap update · office
- **Changed:** Phase 10 client packaging, Phase 11 SDK checklist, Phase 14
  release checks, status totals, architecture plan and repository maps.
- **Check:** Verified the phase checklist and progress counts. Phase 11
  now has seven steps. Rust and Java are standalone remote HTTP and gRPC
  libraries with conformance and package checks. Java uses a Maven library
  targeting Java 17 or later; package coordinates are verified during implementation.
- **Notes for next session:** Continue 5.24 rateLimit. The SDK additions are
  scheduled for Phase 11. Node SDK 1.0 packaging explicitly excludes the
  engine, server, dashboard and CLI.

## 2026-12-18 · Step 5.23 Atomic and CAS · office
- **Changed:** ssdb-core src/atomic.rs, src/lib.rs, tests/common/mod.rs,
  tests/core_atomic.rs and tests/golden/{make-core-atomic.cjs,core-atomic.json}.
  Validates checks and operations, locks all keys, evaluates the original snapshot,
  applies operations in memory, and commits a single batch with TTL index updates.
- **Check:** cargo test -p ssdb-core --test core_atomic passed. 60 Node steps
  and all final raw records matched, including deep equality, failed checks,
  rollback on invalid increments, hash fields, and TTL preservation/removal.
  CAS tests verified one winner among 50 concurrent writers and no lost updates
  among 40 optimistic increments. cargo test --workspace, cargo fmt --check,
  cargo clippy --workspace --all-targets -- -D warnings and Node npm test
  (287/287) all passed.
- **Notes for next session:** 5.24 rateLimit.

## 2026-12-18 · Step 5.22 JSON documents · office
- **Changed:** ssdb-core src/json_doc.rs, src/lib.rs, tests/common/mod.rs,
  tests/core_json_docs.rs and tests/golden/{make-core-json-docs.cjs,core-json-docs.json}.
  Corrected the existing scheduled-backup test cleanup order in node-sdk/tests/backup.test.js.
- **Check:** cargo test -p ssdb-core --test core_json_docs passed (70 Node
  steps and final raw records). All four new modules passed cargo test --workspace,
  cargo fmt --check and cargo clippy --workspace --all-targets -- -D warnings.
  Node npm test initially reported ENOTEMPTY from backup teardown on Windows.
  Registered output-directory cleanup after database close; rerun passed 287/287.
  Deno nodeModulesDir remains none.
- **Notes for next session:** 5.23 Atomic and CAS.

## 2026-12-18 · Step 5.21 Streams · office
- **Changed:** ssdb-core src/stream.rs, src/lib.rs, tests/common/mod.rs,
  tests/core_streams.rs and tests/golden/{make-core-streams.cjs,core-streams.json}.
- **Check:** cargo test -p ssdb-core --test core_streams passed (44 Node
  steps with byte-identical final rows). Automatic, explicit and partial IDs,
  backwards clocks, exclusive ranges, counts, xread and expiry tested.
- **Notes for next session:** 5.22 JSON documents.

## 2026-12-18 · Step 5.20 Geo · office
- **Changed:** ssdb-core src/geo.rs, src/lib.rs, tests/common/mod.rs,
  tests/core_geo.rs and tests/golden/{make-core-geo.cjs,core-geo.json}.
- **Check:** cargo test -p ssdb-core --test core_geo passed. 34 Node
  steps and final bytes match, including coordinate bounds, m/km/mi units,
  member updates, empty searches, and TTL.
- **Notes for next session:** 5.21 Streams.

## 2026-12-18 · Step 5.19 HyperLogLog · office
- **Changed:** ssdb-core src/pf.rs, src/core.rs, src/lib.rs, tests/common/mod.rs,
  tests/core_pf.rs and tests/golden/{make-core-pf.cjs,core-pf.json}.
- **Check:** cargo test -p ssdb-core --test core_pf passed (20 Node steps and
  all final raw records). The reference implements exact JSON identities in
  arrays rather than probabilistic registers. Preserved that storage format,
  ordering, union semantics, destination TTL, and undefined SyntaxError.
- **Notes for next session:** 5.20 Geo.

## 2026-12-18 · Step 5.18 Bits · office
- **Changed:** `engine/crates/ssdb-core/src/{bits,core,lib}.rs`,
  `tests/common/mod.rs`, `tests/core_bits.rs`, and
  `tests/golden/{make-core-bits.cjs,core-bits.json}`. Added five bitmap operations
  and DatabaseLimits.max_bit_offset with the Node default and validation.
- **Check:** `cargo test -p ssdb-core --test core_bits` passed, including all
  71 Node comparison steps and final raw records, the default and custom
  offset boundaries, and prevalidation of BITFIELD. `cargo test --workspace`,
  `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings`
  passed. Node SDK `npm test` passed 287/287.
- **Notes for next session:** 5.19 HyperLogLog. List, set and bitmap operations
  all passed the full workspace recheck. Node's BITOP AND uses the shortest
  input and BITFIELD returns the arithmetic INCRBY result while storing one bit.

## 2026-12-18 · Step 5.17 Sets · office
- **Changed:** `engine/crates/ssdb-core/src/{lib,set}.rs`, `tests/common/mod.rs`,
  `tests/core_sets.rs`, `tests/golden/{make-core-sets.cjs,core-sets.json}`.
- **Check:** `cargo test -p ssdb-core --test core_lists --test core_sets` passed.
  All 45 set steps and final records matched Node, including JSON identities,
  insertion order, stale TTL cleanup and duplicates. List tests passed again.
- **Notes for next session:** 5.18 Bits.

## 2026-12-18 · Step 5.16 Lists · office
- **Changed:** `engine/crates/ssdb-core/src/{list,lib}.rs`, `tests/common/mod.rs`,
  `tests/core_lists.rs`, `tests/golden/{make-core-lists.cjs,core-lists.json}`.
  Added lpush, rpush, lpop, rpop, lrange, llen and lindex.
- **Check:** `cargo test -p ssdb-core list`, `cargo test --workspace`,
  `cargo fmt --check` and `cargo clippy --workspace --all-targets -- -D warnings`
  passed. All 55 Node steps and final records matched. All seven operations
  rejected a non-array payload without changing the stored bytes.
- **Notes for next session:** 5.17 Sets. As in Node, pushing zero items can
  create an empty list. Popping the last item leaves the TTL row for cleanup.

## 2026-12-18 · Step 5.15 Sorted sets, part 2 · office
- **Changed:** `engine/crates/ssdb-core/src/zset.rs`, `tests/common/mod.rs`,
  `tests/core_zsets.rs`, `tests/golden/{make-core-zranges.cjs,core-zranges.json}`.
  Added rank and score ranges, ranks, count, increment and batch removal.
- **Check:** `cargo test -p ssdb-core zset`, `cargo test --workspace`,
  `cargo fmt --check` and `cargo clippy --workspace --all-targets -- -D warnings`
  passed. 88 Node steps and final records matched. Tested 513 tied members across pages.
- **Notes for next session:** 5.16 Lists. The Node reference lives in node-sdk/.

## 2026-12-18 · Recheck through 5.14 and 7.3 · office
- **Changed:** `conformance/run.mjs` waits for server exit before cleanup on Windows.
  Corrected the release total and machine notes in STATUS.md.
- **Check:** Proto and OpenAPI checks, both corpus dumps, three backup verifications,
  docs build (3 SEO warnings), Go vet/tests in cli and dashboard and Rust workspace passed.
  Node passed 287/287 on rerun after one intermittent failure. All 10 local conformance
  suites passed across runs using managed Python and Deno 2.9.9 for the two Deno suites.
  `bash conformance/rollback-gate.sh` passed after fixing cleanup.
- **Notes for next session:** GitHub API rate limit prevented checking remote CI.
  Linux and macOS results were not verified from this machine.

## 2026-12-18 · Step 5.14 Sorted sets, part 1 · office
- **Changed:** `engine/crates/ssdb-core/src/{lib,zset}.rs`, `tests/common/mod.rs`,
  `tests/core_zsets.rs`, `tests/golden/{make-core-zsets.cjs,core-zsets.json}`.
- **Check:** `cargo test -p ssdb-core zset` and `cargo test --workspace` passed.
  All 37 Node script steps and the final raw records matched.
- **Notes for next session:** Step 5.15 adds ranges, ranks, counts, increments
  and range deletion. Reuse the score index bounds in `zcard`. The existing
  record helpers maintain score and TTL rows. Office CMake settings still apply.

## 2026-12-18 · Step 5.13 Hashes · office
- **Changed:** `engine/crates/ssdb-core/src/hash.rs` (new: `hset`, `hget`,
  `hdel`, `hgetall`, `hmget`, `hmset`, `hexists`, `hlen`, `hkeys`,
  `hvals`, `hincrby`, plus `hmget_fields_from_value` /
  `hmset_values_from_value` with 0.5's argument checks), `src/lib.rs`,
  `src/core.rs` and `src/multi.rs` (helpers made crate-visible),
  `tests/core_hashes.rs`, `tests/common/mod.rs` (hash ops, `any_ttl`),
  `tests/golden/make-core-hashes.cjs` + `core-hashes.json` (95 steps), and
  hash cases in `make-core-scans.cjs` + `core-scans.json` (252 steps).
- **Check:** `cargo test --workspace` → all pass; `core_hashes` matches Node
  on every step and the final records (JS key order of `hgetall`/`hvals`
  with index keys first and `__proto__` kept, `😀` fields missed by the
  listings but found by `hget`, a Buffer given to `hmset` writing its bytes,
  stale TTL rows after `hset` overwrites, expired fields skipped without
  deletion by `hgetall`/`hkeys`/`hlen`/`hmget`/`hexists`, deleted by
  `hget`/`hdel`/`hincrby`). `core_scans` now also matches Node on hashes:
  one key per hash, a cursor on `hs:a` resuming at `hs:a;z`, key pages
  inside a hash. Clippy `-D warnings` and `cargo fmt --check` clean; the
  other core generators rewrite their files unchanged.
- **Notes for next session:** `hkeys` keeps storage (bytewise) order, while
  `hgetall`/`hvals` use object order: that is what 0.5 returns. Next: 5.14
  Sorted sets, part 1; add zset cases to `make-core-scans.cjs` too.

## 2026-12-18 · Step 5.12 Multi-key · office
- **Changed:** `engine/crates/ssdb-core/tests/core_multi.rs` (new: runs
  `golden/core-multi.json`), `tests/common/mod.rs` (`mget`, `mset`,
  `msetnx`, `mdelete`, `batch` ops), `src/multi.rs` (rustfmt only). The
  implementation (`src/multi.rs`, `make-core-multi.cjs`, `core-multi.json`)
  was already in commit 45852be ("fix"), without its test or a log entry.
- **Check:** `cargo test -p ssdb-core` → all pass; `core_multi` matches Node
  on all 47 operations and the final records (stale TTL rows left by bulk
  writes, `mdelete`/`batch` counting absent keys, the last entry of a key
  winning at its first position, `msetnx` type error before TTL error,
  `batch` checking the TTL of each key's last op only).
  `cargo clippy --workspace --all-targets --locked -- -D warnings` clean,
  `cargo fmt --check` clean. All seven `make-core-*.cjs` generators rewrite
  their files unchanged (line endings aside).
- **Notes for next session:** this office PC needed `git submodule update
  --init --recursive`, `npm ci` and `npm run build` in node-sdk/ (for the
  golden generators), and the CMAKE / CMAKE_GENERATOR variables in the STATUS
  machine notes. A possible fix in `build.rs`: look through every vswhere
  instance (not `-latest`) and set the generator to match the CMake found.
  Next: 5.13 Hashes; add hash cases to `make-core-scans.cjs` too (5.11 notes).

## 2026-12-17 · Step 7.3: First-run import · home (parallel track)
- **Changed:** `dashboard/internal/store/import.go` (`OpenOrImport(ctx, dir,
  engineDB)`: when `dashboard.sqlite` is missing and the engine file exists,
  open the source with `mode=ro`, require `user_version` 1, `VACUUM INTO`
  `dir/ssdiskdb-config.sqlite.pre-1.0.bak`, build `dashboard.sqlite.import-tmp`
  from that snapshot (admin, sub-accounts as stored, `meta.connection` →
  `settings.connection`, an `import.v0.5` audit row) in one transaction,
  checkpoint, rename into place; sessions and `backup-manager:*` are not
  copied), `import_test.go`; `internal/config` (`--engine-config-db`, env
  `SSDISKDB_ENGINE_CONFIG_DB`, default `~/.ssdiskdb/data/ssdiskdb-config.sqlite`);
  `cmd/ssdiskdb-dashboard` opens the store through `OpenOrImport` and logs
  the import.
- **Check:** `go test ./...` → ok. `TestImportCorpus` on a copy of
  `conformance/corpus/sqlite/v0.5-config.sqlite`: the copy's SHA-256 and its
  folder listing are unchanged (no `-wal`/`-shm` appear), the committed
  corpus is unchanged, the admin and both sub-accounts arrive with their
  hashes (the legacy SHA-256 one too), `connection` arrives, the backup is a
  readable copy. Also: a second start does not import again, no engine file
  → empty store and no backup, schema ≠ 1 refused with no file created, a
  bad row leaves no `dashboard.sqlite` (retry next start). Real binary twice
  on a corpus copy: import logged once, source hash `5a0470b3…` unchanged.
  `go vet`, gofmt, `golangci-lint` → 0 issues.
- **Notes for next session:** the backup goes in the **dashboard's** data
  dir, not next to the source (the plan names the file but not the folder;
  this way the dashboard never writes into the engine's folder). The
  upgrade guide's step 4 matches. Next: 7.4 Passwords (scrypt
  `scrypt$N$r$p$salt$hash`, legacy SHA-256, rehash on sign-in): the corpus
  passwords are in `conformance/corpus/README.md`.

## 2026-12-17 · Step 5.11 Scans · home
- **Files:** `engine/crates/ssdb-core/src/scan.rs` (new: `scan`, `stream_scan`
  → `ScanStream`, `scan_keys`, `scan_keys_under`, `get_all_keys`,
  `get_all_keys_page`, options read from wire objects with 0.5's checks),
  `src/core.rs` (store, `is_safe_integer`, `kinds_of_type` crate-visible),
  `src/lib.rs`, `tests/core_scans.rs`, `tests/common/mod.rs` (scan ops),
  `tests/golden/make-core-scans.cjs` + `core-scans.json` (229 steps),
  `tests/golden/run-script.cjs` (collects an async generator's entries).
- **Check:** `cargo test -p ssdb-core` → all pass, `core_scans` matches Node
  on every step (cursor strings `s:user:10`, `0:YnVsazowMDM`, `"0"`; the
  `count*100` examined stop; `😀` missed by scanKeys, listed by key pages);
  `cargo clippy --workspace --all-targets --locked -- -D warnings` clean.
  The other golden files regenerate byte for byte.
- **Notes:** walks read one snapshot in chunks of 256 and `seek` is a new
  range from `h:<name>;`. Hashes cannot be in the golden yet (no hash ops in
  Rust): unit test `hashes_are_listed_once_and_resumed_past` covers the seek;
  add hash and zset cases to `make-core-scans.cjs` at 5.13/5.14. A number
  cursor `0` is invalid (0.5 compares with "0" before making a string).

## 2026-12-17 · Paths follow the sdk/ → node-sdk/ rename · home
- **Why:** the user renamed `sdk/` to `node-sdk/` (commit 04d98bc). Every
  path that still said `sdk/` broke: CI, Docker, conformance, docs scripts.
- **Changed:** `sdk/` path segments → `node-sdk/` in `.github/` (ci, release,
  codeql, dependabot, go-sdk), `Dockerfile`, `.dockerignore`, `.gitattributes`,
  `CLAUDE.md`, `README.md`, `project-phases/README.md`, `conformance/`
  (runner, corpus scripts, rollback gate and check, docs), `docs/` (scripts,
  guides, and the generated API pages together with their generator template),
  `python-sdk/` (test catalog path, PUBLISHING), `proto/ssdiskdb/v1/admin.proto`
  comments, engine comments, and the golden generators (`sdk-dir.cjs` finds
  sdk/ or node-sdk/; `run-script.cjs` dumps records through the open database).
  `conformance/run.mjs` now relinks a test client whose old link points
  nowhere (node and bun suites). Left alone: `dashboard/` (the parallel
  session's), LOG and phase history, the plan document.
- **Check:** `bash conformance/rollback-gate.sh` → PASS (node + shared suites
  against Node 0.5 from node-sdk/); bun and deno suites PASS; every golden
  generator rewrites its file byte for byte; `cargo test --workspace` → 70
  passed.
- **Notes for next session:** pushes go to `rust-1.0.0` only, never `main`
  (user, 2026-12-17). Deno is not on Git Bash's PATH here: use
  `PATH="$(cygpath -u "$LOCALAPPDATA/Microsoft/WinGet/Packages/DenoLand.Deno_Microsoft.Winget.Source_8wekyb3d8bbwe"):$PATH"`.

## 2026-12-17 · Step 7.2: Store · home (parallel track)
- **Changed:** `dashboard/internal/store/` (`store.go`: `Open(ctx, dir)`
  creates the dir 0700, opens `dashboard.sqlite` (0600) with WAL,
  busy_timeout 5000, foreign keys, synchronous NORMAL, immediate
  transactions, then migrates to the latest schema; `migrate.go`: embedded
  `migrations/NNNN_name.{up,down}.sql`, one transaction per migration,
  recorded in `schema_migrations`, `Migrate(ctx, target)` up or down, a
  file from a newer build refused with `ErrNewerSchema`;
  `migrations/0001_initial`: `admin_account`, `subaccounts` (0.5 column
  shapes and checks), `sessions` (+`created_at`, role check), `settings`
  (+`updated_at`), `audit_log`), `dashboard/go.mod` + `go.sum`
  (`modernc.org/sqlite` v1.64.0, which raised the `go` line to 1.26.0).
- **Check:** `go test ./...` → ok; `TestMigrateUpDownUp`: up → down to 0
  (only `schema_migrations` left) → up, and the schema is identical. Also:
  WAL and foreign keys on, file modes 0700/0600 (not on Windows), data
  survives a reopen, 0.5's constraints hold, a failing migration rolls back
  whole, malformed migration files are refused. `CGO_ENABLED=0 go build` →
  OK. `go vet`, gofmt, `golangci-lint` → 0 issues.
- **Notes for next session:** the user renamed `sdk/` to `node-sdk/`
  (`04d98bc`); comments here already point at `node-sdk/`. Next: 7.3
  First-run import from `conformance/corpus/sqlite/v0.5-config.sqlite`
  (copy it first; never open the source read-write).

## 2026-12-17 · Step 5.10: Key operations · home
- **Changed:** `engine/crates/ssdb-core/src/core.rs` (`rename` (every type,
  expiries and `ttl/` / `zs:` rows moved in one batch, destination cleared
  first, `ERR no such key`), `renamenx`, `list_logical_keys`, `keys_under`,
  `keys(pattern)` (remote namespaces left out), `randomkey`, `dbsize`,
  `flushall` (keeps `config:`, batches of 10,000); `glob_matches` = 0.5's
  `globToRegExp` on UTF-16 units, `*`/`?` never matching line terminators;
  `type` was `key_type` from 5.6), `tests/common/mod.rs` (new ops),
  `tests/core_keyops.rs`, `tests/golden/make-core-keyops.cjs` +
  `core-keyops.json`.
- **Check:** `cargo test -p ssdb-core` → all pass, including
  `key_operations_match_node` (61 steps: 15 glob patterns over keys with `.`,
  `[ab]`, emoji, a newline, namespaced keys; rename with TTL, onto an existing
  key, of a missing or expired key; renamenx; dbsize; flushall keeping the
  markers; randomkey on an empty and a one-key database) and
  `globs_match_like_javascript`. Clippy clean.
- **Notes for next session:** the U+FFFF bound bug also hides keys whose name
  starts with a character above U+FFFF from `keys`/`dbsize` (the golden file
  shows Node leaving out "😀"); kept for parity, as in 5.6. `randomkey`
  is not uniform-random (clock-based index); 0.5 uses Math.random.
  Coordination: a second session runs Phase 7 (`dashboard/`) in parallel; my
  step script now stages and commits only STATUS.md, LOG.md, the phase-05
  file and engine paths.

## 2026-12-17 · Step 5.9: String operations · home
- **Changed:** `engine/crates/ssdb-core/src/core.rs` (`setnx`, `getset`,
  `append`, `strlen`, `incr`, `incrby`, `decr`, `decrby`; `assert_safe_integer`
  / `stored_integer` as 0.5's `assertSafeInteger` / `storedInteger`;
  `NOT_AN_INTEGER`, `WRONGTYPE`), `tests/common/mod.rs` (the new ops,
  `any_num`, `ttl_option`), `tests/core_strings.rs`,
  `tests/golden/make-core-strings.cjs` + `core-strings.json`.
- **Check:** `cargo test -p ssdb-core --test core_strings` → pass: a 65-step
  script gives Node's results, errors and 21 records. It covers setnx/getset
  with TTL, append/strlen in UTF-8 bytes with emoji, `APPEND value must be a
  string`, WRONGTYPE, counters from numbers and digit strings ("+17", "007",
  "-0"), `ERR value is not an integer or out of range` (1.5, "5", null, 2^53,
  "12a", 20 digits, 1.5 stored, an object), the overflow RangeError at
  ±MAX_SAFE_INTEGER, and expiry kept by append/incr up to lazy expiry. Other
  golden scripts still pass. Clippy clean. CI on 9de4c09: 20/20 green (the
  5.6 SDK failure was a flake).
- **Notes for next session:** counters are f64 like JS numbers. Core methods
  take numbers as `f64`; the server layer will map a non-number argument to
  NaN so the same errors come out (the test dispatcher does this with
  `any_num`).

## 2026-12-17 · Step 7.1: HTTP skeleton · home (parallel track)
- **Why out of order:** the user asked for one task in parallel with Phase
  5. Phase 7 lives in `dashboard/` only, and 7.1–7.6 need no engine, so it
  cannot collide with the Rust steps.
- **Changed:** `dashboard/internal/config/` (flags > environment > defaults:
  `--host` 127.0.0.1, `--port` 8970, `--data-dir` `~/.ssdiskdb/dashboard`,
  `--engine-admin` 127.0.0.1:8972, `--engine-token-file` (the token is read
  from a file, never a flag), `--shutdown-timeout` 10s, `--version`; env
  `SSDISKDB_DASHBOARD_HOST/PORT/DATA_DIR`, `SSDISKDB_ENGINE_ADMIN_ADDR`,
  `SSDISKDB_ENGINE_ADMIN_TOKEN_FILE`), `dashboard/internal/server/`
  (`GET /healthz` → `{"status":"ok","service":"ssdiskdb-dashboard",
  "version":…}`, `Serve` with graceful shutdown), `cmd/ssdiskdb-dashboard`
  (`signal.NotifyContext` on Ctrl+C and SIGTERM), tests for all three.
- **Check:** `go test ./...` → ok in cmd, config, server (start on port 0 →
  healthz → stop; an in-flight request finishes during shutdown; a request
  that outlives the timeout makes `Serve` return an error; invalid flags
  rejected). `go vet`, gofmt, `golangci-lint run` → 0 issues. Built binary on
  port 18970: `curl /healthz` → 200 with the JSON above, POST → 405.
- **Notes for next session:** listens on 127.0.0.1 by default (J: the
  dashboard and engine are on one machine); Docker will pass `--host
  0.0.0.0`. From Git Bash, `kill -INT` does not reach a Windows program, so
  the signal path is tested through context cancellation. Next: 7.2 Store
  (`modernc.org/sqlite`, first external dependency of the module).

## 2026-12-17 · Step 5.8: TTL sweeper · home
- **Changed:** `engine/crates/ssdb-core/src/core.rs` (`sweep_expired(batch)`
  = one `runCleanup` pass: up to `batch` due `ttl/` rows oldest first; under
  the key lock, a record whose expiry is still the row's is deleted with its
  `zs:` row, the `ttl/` row always; `start_sweeper(interval_ms, batch)` →
  `SweeperHandle` (tokio task, next pass `interval` after the last ends,
  `stop()` waits for the pass in progress, drop aborts); defaults
  `DEFAULT_SWEEP_INTERVAL_MS = 1000`, `DEFAULT_SWEEP_BATCH = 500` as in
  `sdk/core/ttl.ts`; `parse_ttl_index_key` like `parseIndexKey`; unit tests),
  `Cargo.toml` (tokio rt, time, macros), `tests/core_sweep.rs`,
  `tests/common/mod.rs` (ops `sweep`, `records`; batch size from the golden
  file), `tests/golden/run-script.cjs` (ops `sweep` → `ttlEngine.runCleanup()`,
  `records` → every stored key; writes `ttlOptions`),
  `tests/golden/make-core-sweep.cjs` + `core-sweep.json`, `core-basics.json`
  and `core-ttl.json` regenerated (only the new `ttlOptions` field).
- **Check:** `cargo test -p ssdb-core` → all pass: `sweeper_matches_node`
  (batch size 3; the stored keys after every pass equal Node's, so the bound
  and order are the same; stale rows from an overwrite and from a moved
  expiry delete nothing else), `sweep_deletes_zset_companion_rows`,
  `background_sweeper_runs_and_stops`, `ttl_index_keys_parse_like_node`.
  Clippy clean.
- **Notes for next session:** sorted-set ops are not ported yet, so the `zs:`
  companion is tested with `write_record` directly; the zset golden scripts
  (5.14–5.15) will cover it against Node too. No metrics yet (5.29):
  `SweepStats` carries the counts.

## 2026-12-16 · Step 5.7: TTL operations · home
- **Changed:** `engine/crates/ssdb-core/src/core.rs` (`ttl`, `pttl`,
  `expire`, `pexpire`, `expireat`, `persist`, shared `set_key_expiry`; TTL
  rows already go in the same batch via `write_record`, lazy expiry via
  `read_live_record`), `tests/common/mod.rs` (new: shared golden-script runner
  and op dispatcher), `tests/core_basics.rs` (now uses it), `tests/core_ttl.rs`,
  `tests/golden/run-script.cjs` (new: shared Node runner),
  `tests/golden/make-core-basics.cjs` (uses it; output unchanged, checked
  with cmp), `tests/golden/make-core-ttl.cjs` + `tests/golden/core-ttl.json`.
- **Check:** `cargo test -p ssdb-core --test core_ttl` → pass: a 53-step
  script (ttl/pttl on missing, persistent and expiring keys; expire with
  fractions, 0, negative, Infinity, 1e300; expireat in the future, in the past
  (deletes), not a safe integer; persist; time steps that expire keys) gives
  Node's results and leaves Node's 4 records incl. the moved `ttl/` row.
  `core_basics` still passes. Clippy clean.
- **Notes for next session:** CI run 49866698113 (on 5.6) failed only in "SDK
  (ubuntu-latest, Node 20.19)", npm test; the other three SDK jobs passed,
  nothing in `sdk/` changed since the green 763ac74, and `cd sdk && npm test`
  passes locally (287/287): a flaky test (log needs auth to read). Watch the
  next run. New golden scripts: add steps to a `make-core-*.cjs` with
  `runScript(name, steps)`, and ops to `tests/common/mod.rs` `call`.

## 2026-12-16 · Step 5.6: Core basics · home
- **Changed:** `engine/crates/ssdb-core/src/core.rs` (new: `Core<S: Storage>`
  on `AsyncStorage` with `KeyLocks` and an injectable `Clock`;
  `Core::open(storage, CoreOptions)` writes the two 0.5 format markers on an
  empty store; record layer `read_record`, `read_live_record` (deletes an
  expired record with its `ttl/` and `zs:` rows), `write_record`,
  `remove_live_record`, `zset_companion_keys`; `get`, `set` (ttl, nx, xx,
  keepTtl, get), `del` (with `type`), `key_type`, `exists`; `CoreError` named
  like 0.5's JS errors), `src/lib.rs`, `Cargo.toml` (depends on
  ssdb-storage), `tests/core_basics.rs`, `tests/golden/make-core-basics.cjs`
  + `tests/golden/core-basics.json`, `engine/Cargo.lock`.
- **Check:** `cargo test -p ssdb-core --test core_basics` → pass: a 59-step
  script (values of every kind, Buffers, unicode and empty keys, TTL with a
  fixed clock and expiry on read, nx/xx/get/keepTtl, the four error
  messages, del by type) gives Node's 51 results and leaves Node's 17
  records byte for byte (markers, the stale `ttl/` row a TTL-less overwrite
  leaves). Workspace: 62 tests pass. Clippy clean.
- **Notes for next session:** **0.5 bug kept for parity** (decide later, fix in
  both): listing a hash's or sorted set's fields uses the bound `prefix` +
  U+FFFF, so a field starting with a character above U+FFFF (emoji) is missed
  by `del`, `type` and friends (`node_prefix_range` in core.rs). No cache or
  metrics yet (5.26–5.29): `get` follows 0.5's cache-disabled path. Markers
  are written only on an empty store; old folders are 5.33.

## 2026-12-16 · Step 5.5: locks.rs · home
- **Changed:** `engine/crates/ssdb-core/src/locks.rs` (new: `KeyLocks` with
  4,096 FIFO-fair `tokio::sync::Mutex` shards by default, `shard_of` (fixed
  SipHash), `lock(key)`, `lock_many(keys)` taking shards sorted and deduped,
  `KeyGuard`), `src/lib.rs`, `Cargo.toml` (tokio `sync`; dev: multi-thread,
  macros, time), `engine/Cargo.lock`.
- **Check:** `cargo test -p ssdb-core locks` → 3 passed, including
  `stress_64_tasks_no_deadlock_no_lost_increment` (64 tasks × 200 rounds on 8
  worker threads, 1–4 unsorted, sometimes repeated keys from 24 over only 8
  shards, read → yield → write; finishes within the 60 s deadlock timeout and
  every counter equals its expected count) and `a_key_waits_for_its_holder`.
  Clippy clean.
- **Notes for next session:** 0.5 locks exact keys with promise chains; Rust
  locks shards (keys sharing a shard also wait for each other, which costs
  only concurrency). Guards borrow the `KeyLocks`, so `Core` owns it.

## 2026-12-16 · Step 5.4: value.rs · home
- **Changed:** `engine/crates/ssdb-core/src/value.rs` (new: `Value`
  (Undefined, Null, Bool, Number, String, Bytes, Array, Object in JS order),
  `from_js`, `from_wire`/`to_wire` (`$ssdb` tags undefined / buffer /
  object), `to_storage_js`/`to_storage_json` (JSON.stringify semantics:
  undefined left out or null, nested Buffer as `{"type":"Buffer","data":[..]}`),
  `encode_payload`/`decode_payload` (0x00+JSON, 0x01+bytes, legacy raw JSON,
  `ssdiskdb:bytes:`, invalid JSON → string, invalid UTF-8 → U+FFFD, 0x02 and
  `gcm:v1:` → `LegacyEncryptedValue`), Node-compatible `base64_encode` /
  lenient `base64_decode`), `src/lib.rs`, `tests/value.rs`,
  `tests/golden/make-value.cjs` + `tests/golden/value.json`.
- **Check:** `cargo test -p ssdb-core value` (2 unit tests) and
  `cargo test -p ssdb-core --test value` → pass: **all 288 data payloads**
  of both corpora decode to the same value as Node (compared through the wire
  form) and encode back to Node's bytes (every non-legacy payload unchanged);
  17 odd payloads and 19 wire-tag cases match. Clippy clean.
- **Notes for next session:** golden payloads are read with Node's private
  `DatabaseCore.prototype.decodePayload` / `encodePayload` (they do not use
  `this`). Base64 decoding follows Node: both alphabets, junk skipped, the
  first `=` ends the data.

## 2026-12-16 · Step 5.3: js_json.rs · home
- **Changed:** `engine/crates/ssdb-core/src/js_json.rs` (new: `JsValue`,
  `JsObject` with JavaScript key order (array-index keys first, ascending;
  repeated keys keep first position, last value), `parse` (strict
  `JSON.parse` grammar, depth limit 512), `stringify`, `number_to_string`
  (ECMAScript Number::toString), `write_string`, `array_index`),
  `src/lib.rs`, `tests/js_json.rs`, `tests/golden/make-json.cjs` +
  `tests/golden/json.jsonl` (10,500 cases, fixed-seed PRNG).
- **Check:** `cargo test -p ssdb-core js_json` → 4 unit tests pass;
  `cargo test -p ssdb-core --test js_json` → **all 10,500 Node cases match
  byte for byte**: 4,002 `String(number)` (random bit patterns, every power of
  ten 1e-330..1e310, thresholds 1e21 / 1e-7, -0, NaN, ±Infinity) and 6,498
  `JSON.stringify(JSON.parse(text))` (random nested values with control
  characters, U+2028, emoji, index-like keys, random indentation; plus
  hand-written number forms, escapes, duplicate keys). Clippy clean.
- **Notes for next session:** the one documented difference: a lone UTF-16
  surrogate escape (`"\ud800"`) becomes U+FFFD (Rust strings are UTF-8; gRPC
  strings cannot carry one either). Deeper than 512 levels is refused.
  `value.rs` (5.4) builds on `JsValue`.

## 2026-12-16 · Step 5.2: codec.rs · home
- **Changed:** `engine/crates/ssdb-core/src/codec.rs` (new: `encode_record`,
  `decode_record` → `DecodedRecord { payload: &[u8], expires_at: Option<u64>,
  version }`, `is_legacy_record`, flag constants), `src/lib.rs`,
  `tests/codec.rs`, `tests/golden/make-codec.cjs` + `tests/golden/codec.json`.
- **Check:** `cargo test -p ssdb-core codec` (2 unit tests) and
  `cargo test -p ssdb-core --test codec` → all pass: **all 379 records** of
  both 0.5 corpora (read from the `.dump` files) decode to the same expiry,
  payload, version and legacy flag as Node (43 with a TTL, 17 legacy), plus
  11 odd records (empty, truncated TTL headers, legacy JSON) and 7 encodings
  byte for byte. Clippy clean.
- **Notes for next session:** expiry is `u64` in Rust (Node turns it into a
  Number, exact up to 2^53). A truncated TTL record reads as all payload, as
  in 0.5. Filter tip: `cargo test -p ssdb-core codec` matches unit tests only;
  add `--test codec` for the golden file.

## 2026-12-16 · Step 5.1: keys.rs · home
- **Changed:** `engine/crates/ssdb-core/src/keys.rs` (new: all of
  `sdk/core/keys.ts`: prefixes, `DATA_PREFIXES`, `DERIVED_PREFIXES`, escaping,
  `storage_key`/`storage_prefix`, `parse_storage_key`, `readable_storage_key`,
  `server_namespace_prefix`/`decode_server_id`/`split_namespace`,
  `kind_type_name`, `config_key`, `ttl_index_key` (19 digits) and
  `ttl_index_range`, `encode_score`/`decode_score` (ordered 16 hex), zset
  index key/prefix/end/parse, `is_derived_key`, and the unused 0.x helpers
  `data_key`, `client_data_key`, `parse_kind` kept for parity),
  `src/lib.rs`, `Cargo.toml` (dev: serde_json), `tests/keys.rs`,
  `tests/golden/make-keys.cjs` + `tests/golden/keys.json` (7,156 cases),
  `engine/Cargo.lock`.
- **Check:** `cargo test -p ssdb-core keys` → the 5 unit tests plus
  `keys_match_node_golden_values` (all 7,156 Node cases equal) pass. Clippy
  clean.
- **Notes for next session:** regenerate the golden values with
  `node engine/crates/ssdb-core/tests/golden/make-keys.cjs` (needs
  `sdk/dist`). Scores travel as JS `String(number)` text in golden files; the
  test has a `js_number` helper (5.3 `js_json.rs` will make it general).
  `decode_score` returns `None` on bad hex where Node would throw.

## 2026-12-16 · Step 4.11: Crash test and three operating systems · home
- **Changed:** `engine/crates/ssdb-storage/tests/crash.rs` (new: the test
  binary re-runs itself as a child (`SSDB_CRASH_CHILD=<folder>`) that writes
  50-key batches without pause, some synced; the parent kills it 5 times
  (after 40/150/5/300/90 ms), reopens, and checks every batch is whole, the
  batches are 0..n with no gap, `last` agrees, and nothing that survived an
  earlier crash is lost), `.github/workflows/ci.yml` (engine job on Linux
  also builds sdk and runs `conformance/rollback-gate.sh`). Commit `763ac74`.
- **Check:** CI run 49862723030 on `763ac74` is **green**: Engine (Rust) on
  ubuntu-latest, macos-latest and windows-latest (fmt, clippy, 38 tests incl.
  the corpus gate and crash test), the rollback gate on Linux, and every
  other job. Locally the crash test kept 173 → 2228 whole batches.
- **Notes for next session:** Phase 4 is complete. The child signals
  "started" through a marker file (`<folder>.started`): stdout from a libtest
  child was never seen by the parent, and the first version hung. Next:
  Phase 5, step 5.1 `keys.rs`.

## 2026-12-16 · Step 4.10: Rollback gate · home
- **Changed:** `conformance/rollback-gate.sh` (new), `conformance/rollback-check.cjs`
  (new), `conformance/run.mjs` (`--local --path <folder>` serves an existing
  folder in place), `engine/crates/ssdb-compat/src/{lib.rs,main.rs}`
  (`write_rollback_keys` / `ssdb-compat write-rollback-keys <folder> <count>`:
  0.5 string records `s:rollback:NNNN` = `00 00 "value-N"`, one synced batch).
- **Check:** `bash conformance/rollback-gate.sh` → exit 0, `rollback-gate: PASS`.
  It copies v0.5-full to a temp folder, Rust writes 1,000 records and closes,
  `rollback-check.cjs` confirms all 233 original records are byte-identical
  and the 1,000 new ones are in 0.5 format, Node 0.5 opens the folder and
  reads them (plus user:1, legacy:object, board), then the 2.1 suites run
  against a Node 0.5 server on that folder: node + shared PASS, 0 failing.
  `cargo test -p ssdb-compat` → 5 passed (new:
  rollback_keys_use_the_0_5_record_format). Clippy clean.
- **Notes for next session:** the gate needs a built `sdk/dist` and bash (Git
  Bash on Windows). It is not in CI yet; 4.11 adds the crash test and CI.

## 2026-12-16 · Step 4.9: Corpus read gate · home
- **Changed:** `engine/crates/ssdb-compat/src/lib.rs` (`dump_folder`: copies
  the folder to a temp dir without `LOCK`, opens the copy with
  `LevelStorage` (create-if-missing off), prints `key-hex<TAB>value-hex`
  lines), `src/main.rs` (binary `ssdb-compat dump <folder>`, `--version`),
  `Cargo.toml` (depends on `ssdb-storage`, `[[bin]]`).
- **Check:** `diff <(ssdb-compat dump conformance/corpus/v0.5-full)
  conformance/corpus/v0.5-full.dump` → empty (233 records); same for
  v0.5-basic (146). **Snappy works**: v0.5-full is a compacted snappy
  `.ldb` table. Also as `cargo test -p ssdb-compat`: `corpus_dumps_match_node`
  (both corpora, so CI runs the gate on all three OSes),
  `dumping_does_not_change_the_folder`, refuses a folder without CURRENT.
  Clippy clean.
- **Notes for next session:** the gate test reads `conformance/corpus` through
  `CARGO_MANIFEST_DIR/../../..`, so it needs the repo checkout (CI has it).

## 2026-12-16 · Step 4.8: In-memory storage · home
- **Changed:** `engine/crates/ssdb-storage/src/mem.rs` (new: `MemStorage`, a
  `BTreeMap` in `RwLock<Arc<_>>` with copy-on-write snapshots, `MemSnapshot`;
  batches applied under the write lock; `property("mem.keys")`),
  `src/lib.rs` (exports, docs).
- **Check:** `cargo test -p ssdb-storage --locked` → 26 passed. The shared
  suite runs on both stores: `storage_suite_on_leveldb` and
  `storage_suite_on_memory` (`--nocapture` shows 18 "storage suite:" lines =
  9 tests × 2), plus concurrent writers on each, and
  `async_storage_on_leveldb` / `async_storage_on_memory`. Clippy clean.
- **Notes for next session:** `MemStorage` ignores `sync` and `compact`. An
  inverted range returns nothing (`BTreeMap::range` would panic).

## 2026-12-16 · Step 4.7: Storage trait · home
- **Changed:** `engine/crates/ssdb-storage/src/lib.rs` (`Storage` trait:
  `get`, `multi_get`, `write(batch, sync)`, `snapshot`, `iter(range,
  direction, limit, snapshot)`, `compact`, `property`; `StorageSnapshot`
  trait; storage-neutral `Batch`/`BatchOp`, `KeyRange` with
  included/excluded/open ends + `prefix`/`between`/`half_open`,
  `prefix_end`, `Direction`, `Error`/`ErrorKind` (LockConflict, NotFound,
  Other)), `src/level.rs` (`LevelStorage`, `LevelSnapshot`, `repair` and
  `destroy` as inherent functions), `src/asyncs.rs` (`AsyncStorage`: every
  call on `tokio::task::spawn_blocking`), `src/suite.rs` (one generic suite
  for every implementation), `Cargo.toml` (tokio `rt`; dev: multi-thread +
  macros), `engine/Cargo.lock`.
- **Check:** `cargo test -p ssdb-storage --locked` → 23 passed, including
  `storage_suite_on_leveldb` (get/write, batch order, multi_get, snapshot
  isolation, bytewise scan order both ways, 10 ranges both ways, paging
  forward and backward on a snapshot, compaction, unknown property, 4
  concurrent writers) and `async_storage_on_leveldb` (the same through
  `AsyncStorage`, 8 concurrent tasks). Clippy clean.
- **Notes for next session:** scans return owned pages (`limit`); page on with
  `Bound::Excluded(last_key)` on the same snapshot (a LevelDB iterator cannot
  cross an `.await`). The trait is synchronous; async code goes through
  `AsyncStorage`. 4.8 adds `MemStorage` and runs `suite::run_all` on it.

## 2026-12-16 · Step 4.6: Maintenance calls · home
- **Changed:** `engine/crates/ssdb-storage/src/leveldb.rs`:
  `Db::compact_range(start, end)`, `Db::property(name) -> Option<String>`,
  `Db::repair(path)`, `Db::destroy(path)` (shared `on_closed_folder`,
  `c_path` helper).
- **Check:** `cargo test -p ssdb-storage` → 19 passed. New: compact_range
  writes `.ldb` tables, drops deleted keys, keeps the rest (also a bounded
  range); `leveldb.stats` / `num-files-at-level0` / `sstables` return
  values, unknown names `None`; repair rebuilds a folder whose `CURRENT` and
  `MANIFEST` files were deleted (table data and the last log write come
  back); destroy refuses an open folder (LOCK), deletes a closed one, and
  is a no-op on an empty folder. Clippy clean.
- **Notes for next session:** **LevelDB 1.23 `RepairDB` does not take the
  LOCK file**, so it cannot refuse an open folder (the test found it;
  `DestroyDB` does lock). The doc comment says so; the engine must only
  repair before opening (Phase 5 startup repair, the CLI `repair` command).

## 2026-12-16 · Step 4.5: Iterators and snapshots · home
- **Changed:** `engine/crates/ssdb-storage/src/leveldb.rs`: `Snapshot`
  (`Db::snapshot(&Arc<Db>)`, holds the `Arc<Db>`, `get`, `iter`; `Send +
  Sync`) and `Iter<'s>` (borrows its snapshot; `seek_to_first`,
  `seek_to_last`, `seek`, `next`, `prev`, `valid`, `key`, `value`, `status`;
  range = start included, end excluded; `Send`, not `Sync`). `Db::get` and
  `Snapshot::get` share `get_with`. The 4.4 atomicity test now uses the safe
  `Snapshot`.
- **Check:** `cargo test -p ssdb-storage` → 15 passed. New: full scan is
  bytewise both ways over `00`, `a`, `b`, `b 00`, `z`, `EF BF BF`,
  `F0 9F 98 80`, `FF`; seven ranges forward and backward (incl.
  `EF..F0` → only `EF BF BF`, empty ranges); `seek` clamps to the range;
  a snapshot does not see later puts, deletes or batches; a snapshot keeps
  the database open (folder stays locked until it drops). Clippy clean.
- **Notes for next session:** `next`/`prev`/`key`/`value` assert on an
  invalid iterator (a programming error, not a LevelDB error).

## 2026-12-16 · Step 4.4: Write batches · home
- **Changed:** `engine/crates/ssdb-storage/src/leveldb.rs`: `WriteBatch`
  (`put`, `delete`, `clear`, `len`, `is_empty`; `Send`, freed in `Drop`) and
  `Db::write(&batch, sync)`.
- **Check:** `cargo test -p ssdb-storage` → 10 passed. New: a batch applies
  in order and only when written (later ops win, a cleared batch writes
  nothing); **all-or-nothing**: while a thread writes 2,000 batches setting
  `a` and `b` together, readers on a snapshot never see them differ; sync
  batch/put/delete survive a reopen. Clippy clean.
- **Notes for next session:** the atomicity test uses a raw snapshot through
  `ssdb-leveldb-sys`; switch it to the safe `Snapshot` in 4.5.

## 2026-12-16 · Step 4.3: Safe `Db` handle · home
- **Changed:** `engine/crates/ssdb-storage/src/leveldb.rs` (new: `Db`,
  `Options` with the `level` defaults — create-if-missing, snappy, 8 MiB
  cache, 4 MiB write buffer, 4 KiB blocks, 1000 files, 2 MiB tables —
  `Error` with `is_lock_conflict`/`is_not_found`, `check()` that frees every
  `errptr` with `leveldb_free`), `src/lib.rs` (`pub mod leveldb`),
  `Cargo.toml` (depends on `ssdb-leveldb-sys`).
- **Check:** `cargo test -p ssdb-storage` → 7 passed: open creates the folder,
  missing folder without create-if-missing, error-if-exists, second open
  hits the LOCK until the first closes, get/put/delete (binary key, empty
  value, survives a close), 8 threads sharing one `Arc<Db>`. Clippy clean.
- **Notes for next session:** `Db::open` returns `Arc<Db>`; `Drop` closes the
  database, then frees the cache and the option objects. Paths must be UTF-8
  (LevelDB 1.23's Windows env uses the narrow API: non-ASCII paths are not
  tested yet). Writes take `sync: bool` (two stored write options).

## 2026-12-16 · Step 4.2: Raw FFI declarations · home
- **Changed:** `engine/crates/ssdb-leveldb-sys/src/lib.rs`: opaque types and
  `unsafe extern "C"` declarations for open, close, put, get, delete, write,
  writebatch (create/destroy/clear/put/delete), iterators, snapshots, read
  and write options, options (create-if-missing, error-if-exists, paranoid
  checks, write buffer, open files, cache, block size, max file size,
  compression), LRU cache, compact_range, property_value, repair_db,
  destroy_db, free; module docs on the `errptr` and `leveldb_free` rules.
- **Check:** `cargo test -p ssdb-leveldb-sys` → `raw_open_put_get_close` ok
  (open, put, get, missing key, batch with delete, iterate, `leveldb.stats`,
  close, reopen, destroy). `cargo clippy --workspace --all-targets -D
  warnings` clean.
- **Notes for next session:** step 4.1 was committed (`0fc69cc`) and pushed
  at the user's request; CI run 49856176396 → engine job green on
  ubuntu, macos and windows (LevelDB + Snappy build and link everywhere).
  `gh` is not installed on the home PC (the public Actions API works).

## 2026-12-16 · Step 4.1: Vendor LevelDB · home
- **Changed:** `.gitmodules` + submodules `engine/crates/ssdb-leveldb-sys/leveldb`
  (google/leveldb tag `1.23`, `99b3c03`) and `.../snappy` (google/snappy tag
  `1.2.2`, `6af9287`); `engine/crates/ssdb-leveldb-sys/build.rs` (cmake crate,
  Release build of both, `HAVE_SNAPPY=1` forced, `HAVE_CRC32C`/`HAVE_TCMALLOC`
  forced 0, static link, C++ runtime per target, falls back to Visual Studio's
  CMake via vswhere), `Cargo.toml` (`links = "leveldb"`, build-dependency
  `cmake`), `src/lib.rs` (`leveldb_major_version`/`minor_version` + test),
  `engine/Cargo.lock`, `.gitignore` (`!engine/crates/ssdb-leveldb-sys/leveldb/`:
  the `*db/` rule hid the submodule), `.github/workflows/ci.yml` (engine job
  checks out submodules, not recursively).
- **Check:** `cargo test -p ssdb-leveldb-sys` → `links_leveldb_1_23` ok
  (1, 23). The generated `port_config.h` has `HAVE_SNAPPY 1`. Workspace:
  `cargo fmt --check` clean, `clippy -D warnings` clean, `cargo test` 6
  passed.
- **Notes for next session:** the submodules are **staged** (`git add`),
  not committed; commit `.gitmodules`, both submodule entries and
  `build.rs` together. Other machines need `git submodule update --init`.
  The CI engine job has not run with the submodules yet: check it after
  the push (Linux and macOS link `stdc++` / `c++`). Snappy and LevelDB build
  in separate `OUT_DIR` folders; LevelDB's `leveldbutil` needs Snappy's lib
  folder on its linker path (`CMAKE_EXE_LINKER_FLAGS`).

## 2026-12-16 · Step 3.2 ticked: Go modules · home (Phase 3 done)
- **Changed:** `project-phases/` only (tick, STATUS, this entry). The code is
  commit `e1a9592` (entry below), which also added `!cli/cmd/ssdiskdb/` to
  `.gitignore`: the `*db/` rule for data folders hid the CLI's entry point.
- **Check:** GitHub CI run 49851532780 on `e1a9592` → all 20 jobs green,
  including `Go modules (dashboard|cli, ubuntu|macos|windows)` (vet, test,
  golangci-lint on ubuntu).
- **Notes for next session:** Phase 4 needs **CMake**, which the home PC
  does not have (see Machine notes). Work in one session at a time.

## 2026-12-16 · Step 3.2: Go modules (not ticked: CI pending) · home
- **Changed:** `dashboard/` (module `github.com/manojgowdain/ssdiskdb/dashboard`,
  `cmd/ssdiskdb-dashboard`, `internal/version`, `.golangci.yml`), `cli/`
  (module `.../ssdiskdb/cli`, `cmd/ssdiskdb`, `internal/version`,
  `.golangci.yml`), `.github/workflows/ci.yml` (job `go-modules`: `go vet`
  and `go test ./...` on ubuntu, macos and windows for each module;
  golangci-lint v2.16 on ubuntu).
- **Check:** in both modules `gofmt -l .` → empty; `go vet ./...` → OK;
  `go test ./...` → ok (one test each); `golangci-lint run ./...` (v2.16,
  installed with `go install`) → 0 issues. `go run` prints
  `ssdiskdb-dashboard 1.0.0-dev` and `ssdiskdb 1.0.0-dev`; `-ldflags "-X
  …/internal/version.Version=9.9.9"` overrides it. **CI not run yet**: the
  commit and push were blocked in this session (auto mode), so the step is
  not ticked.
- **Notes for next session:** `go 1.25` in both go.mod files (CI uses it via
  `go-version-file`); no `go.work` at the root, so `test/go` and `go-sdk`
  are unaffected. Version `1.0.0-dev` matches `engine/Cargo.toml`; Phase 14
  sets all three from one place. golangci-lint flagged an unchecked
  `fmt.Fprintf`, so `run` returns the write error.

## 2026-12-16 · Step 3.1 ticked; full re-verification of phases 0–3.1 · home
- **Changed:** `.gitattributes` (`conformance/corpus/** -text`: with
  `core.autocrlf=true` a Windows checkout would turn the LevelDB `CURRENT`
  files, the dumps and the JSON Lines export into CRLF, and the corpus would
  not open or compare). `docs/content/guides/upgrade-to-1.0.mdx`: "is 0.5
  stopped?" now uses `ssdiskdb service status` (`ssdiskdb check` is forwarded
  to a running server, so it cannot tell), and the dashboard import backup is
  named `ssdiskdb-config.sqlite.pre-1.0.bak`.
- **Check (all re-run locally):** `cd sdk && npm run build && npm test` →
  287/287; contract scripts (`sync-proto`, `embed-proto`, `export-openapi`
  `--check`, `check-proto`) → OK (26 + 39 RPCs); `dump-corpus.cjs` twice on
  basic and full → identical to the committed dumps (146 and 233 records),
  every prefix present; `ssdiskdb verify` on plain, gzip and encrypted
  backups → OK, 180 records; `node conformance/run.mjs --local` → 10/10
  suites pass; `cd docs && npm run build` → OK; `cargo fmt --check`,
  `clippy -D warnings`, `cargo test --workspace` → clean, 5 passed. A fresh
  `core.autocrlf=true` clone keeps the corpus bytes. Pushed `eb5b0f6` and
  `2fe4d9b`; **GitHub CI run 49842190963 → all 14 jobs green**, including
  `Engine (Rust, ubuntu/macos/windows)` and `Contract` (its first run on
  GitHub).
- **Notes for next session:** several Claude sessions ran in this folder at
  once on 2026-12-16; use one at a time. Next: 3.2 Go modules.

## 2026-12-16 · Step 3.1: Cargo workspace (not ticked: CI pending) · home
- **Changed:** `engine/Cargo.toml` (workspace: edition 2024, resolver 3,
  version `1.0.0-dev`, `rust-version` 1.85, workspace lints), `engine/Cargo.lock`,
  `engine/crates/{ssdb-leveldb-sys,ssdb-storage,ssdb-core,ssdb-server,ssdb-compat}/`
  (empty library crates with a `VERSION` constant and one test; `ssdb-server`
  also has the `ssdiskdb-server` binary, which prints its version);
  `.github/workflows/ci.yml` (new `engine` job: fmt, clippy `-D warnings`, test,
  on ubuntu, macos and windows; CI now also runs on pushes to `rust-1.0.0`);
  `.gitignore` (`engine/target/`).
- **Check:** `cd engine && cargo test --workspace` → 5 passed; `cargo fmt
  --all --check` → OK; `cargo clippy --workspace --all-targets -- -D warnings`
  → 0 warnings; `cargo run -p ssdb-server` → `ssdiskdb-server 1.0.0-dev`.
  **CI not run yet** (needs a push), so the step is not ticked.
- **Notes for next session:** the crates have no dependencies on each other
  yet: Cargo 1.100 warns about unused path dependencies, so each phase adds
  the ones it uses (the graph is in the comment at the top of
  `engine/Cargo.toml`). Until this push, CI never ran on `rust-1.0.0` (it
  only ran on `main` and pull requests), so the Phase 1 `contract` job
  has not run on GitHub yet either.

## 2026-12-16 · Step 2.7: Upgrade runbook · home (Phase 2 done)
- **Changed:** `docs/content/guides/upgrade-to-1.0.mdx` (new, `unlisted:
  true`, draft notice): before you start (0.5 only, embedded mode gone,
  ports, disk space), back up + verify, stop, copy the folder, start 1.0 on
  the copy, verify, roll back (original folder, or `data-1.0` with 0.5, or
  restore the backup), clean up.
- **Check:** `cd docs && npm run build` → exit 0 (docusaurus build,
  check-site, seo-audit --strict: 258 pages, 0 errors, 3 warnings as
  before). The page is built at `/guides/upgrade-to-1-0/` with `noindex`,
  and is absent from the sidebar and the sitemap.
- **Notes for next session:** link the page (remove `unlisted`) in Phase 14,
  and replace the 1.0 commands (`ssdiskdb-server --path`,
  `ssdiskdb-dashboard`) with their final flags once Phases 6, 7 and 9 exist.
  The rollback paragraph promises that 0.5 opens a folder 1.0 wrote; the
  rollback gate in Phase 5 must prove it. **Phase 2 is complete; next is
  3.1 Cargo workspace.**

## 2026-12-16 · Step 2.6: SQLite corpus · home
- **Changed:** `conformance/corpus/make-sqlite-corpus.cjs`,
  `conformance/corpus/sqlite/v0.5-config.sqlite`,
  `conformance/corpus/README.md` (accounts and passwords),
  `sdk/tests/config-store.test.js` (new test: "every account in the SQLite
  corpus signs in to the 0.5 dashboard").
- **Check:** `node --test tests/config-store.test.js` → 7/7. Admin, senior
  (scrypt) and junior (pre-0.4 SHA-256) sign in through `/api/login` with
  the right role; a wrong password → 401; the SHA-256 hash becomes scrypt.
  Servers and meta keys read back. `cd sdk && npm test` → 287/287. The corpus
  file's SHA-256 is unchanged after the run (the test uses a copy).
- **Notes for next session:** the file is written in journal mode `delete`
  and vacuumed, so it is a single file. 0.5 switches it back to WAL when it
  opens. Times are fixed (2026-12-16T12:00Z) except `admin_account.updated_at`,
  which `setAdmin` stamps itself. For step 7.x (Go dashboard import), this is
  the file to import from.

## 2026-12-16 · Step 2.5: Backup corpus · home
- **Changed:** `conformance/corpus/make-backups.cjs`,
  `conformance/corpus/backups/` (`v0.5-full.plain.ssdbak`,
  `v0.5-full.gzip.ssdbak`, `v0.5-full.encrypted.ssdbak`, `v0.5-full.jsonl`),
  `conformance/corpus/README.md` (file list, passphrase
  `ssdiskdb-corpus-passphrase-v1`).
- **Check:** `ssdiskdb verify` on plain, gzip and encrypted (with
  `SSDISKDB_BACKUP_PASSPHRASE`) → all three "OK: 180 records, content
  verified", exit 0. A wrong passphrase → FAILED, exit 1. `v0.5-full` still
  dumps identical to `v0.5-full.dump` (the CLI ran on a temp copy).
- **Notes for next session:** 180 records = 233 in the dump minus the
  derived `ttl/` (24) and `zs:` (27) rows and the 2 `config:` markers, which
  backups do not store. The JSON Lines export has 180 lines.

## 2026-12-16 · Step 2.4: Corpus, part 2 · home
- **Changed:** `conformance/corpus/make-corpus.cjs` (kind `full`: lists,
  sets, streams, JSON, geo, pf, rate limits, bitmaps, names above U+FFFF,
  binary values, 9 legacy raw-JSON records written with `level` after the
  engine closes), `conformance/corpus/README.md`,
  `conformance/corpus/v0.5-full/`, `conformance/corpus/v0.5-full.dump` (233
  records).
- **Check:** every prefix in `DATA_PREFIXES` (`s h z l st pf geo x json rl`)
  plus `ttl/` and `zs:` appears in `v0.5-full.dump` → OK; dump twice →
  identical. Node 0.5 reopens a copy and reads the legacy, binary, stream,
  astral, JSON and pf values.
- **Notes for next session:** streams use explicit IDs and rate limits a
  10-year period, so nothing in the corpus expires before 2100. The
  rate-limit state still stores the time it was written, like the format
  markers, so rebuilds differ from the committed dump.

## 2026-12-16 · Step 2.3: Corpus, part 1 · home
- **Changed:** `conformance/corpus/make-corpus.cjs` (kind `basic`),
  `conformance/corpus/dump-corpus.cjs`, `conformance/corpus/README.md`,
  `conformance/corpus/v0.5-basic/` (LevelDB folder + its
  `ssdiskdb-config.sqlite`), `conformance/corpus/v0.5-basic.dump` (146
  records: `s`, `h`, `z`, `zs`, `ttl`, `config` prefixes; root namespace plus
  `client:app-a:` and `client:%3A%3A1:`).
- **Check:** both files exist; `dump-corpus.cjs v0.5-basic` run twice →
  `cmp` identical. Node 0.5 reopens a copy and reads strings, hashes, zset
  order, the `::1` namespace and the TTL.
- **Notes for next session:** make-corpus compacts the folder into a snappy
  `.ldb` table (plan risk R1) and drops `LOCK`/`LOG`. A rebuild is **not**
  byte-identical (the `config:format:*` markers store write time; one TTL
  index key moved by 1 ms between builds), so the committed folder + dump
  are the reference. TTL keys expire 2100-01-01 via `expireat`. The dump
  reads a temp copy, so the corpus is never opened in place.

## 2026-12-16 · Step 2.2: More languages in the runner · home
- **Changed:** `conformance/run.mjs` (suites `python`, `python-shared`, `go`,
  `go-shared`, `bun`, `bun-shared`, `deno`, `deno-shared`; each installs its
  working-copy client into git-ignored folders), `conformance/README.md`;
  `test/python/{run.py,test_e2e.py}`, `test/go/{main.go,run/main.go}`,
  `test/bun/{run.mjs,test.mjs}`, `test/deno/{run.ts,test.ts}` (URLs from the
  environment, `.env` optional, embedded checks skipped with
  `SSDISKDB_EMBEDDED=0`, isolation skipped without `SSDISKDB_OTHER_URL`);
  **`sdk/mod.ts`: added `export { default }`**. The Deno suite found that the
  JSR module had no default export while npm has one (0.x bug, fixed).
- **Check:** `conformance/run.sh --local` → all 10 suites PASS against Node
  0.5 (node 41/41, python 38/38, go 38/38, bun 39/39, deno 41/41, every
  `-shared` suite 0 failing). `cd sdk && npm test` → 286/286.
- **Notes for next session:** Go and Deno were installed on this PC with
  winget. `REDIS_URL` now always means the server-ID login. The main
  keyspace check uses the new `SSDISKDB_REDIS_MAIN_URL` (set by `--local`).
  `CONFORMANCE_CLIENT=npm` fails on the shared suites: the published 0.5.0
  clients have no `rateLimit` (expected until 0.5.1 is released). The
  `mod.ts` fix belongs in the 0.5.1 changelog when it is next touched.

## 2026-12-16 · Step 2.1: Conformance runner · home
- **Changed:** `conformance/run.mjs` (the runner), `conformance/run.sh`,
  `conformance/run.ps1` (wrappers), `conformance/README.md`;
  `test/node/suite.mjs` (`loadEnv` reads the environment, `.env` optional;
  isolation check skipped without `SSDISKDB_OTHER_URL`), `test/node/test.mjs`
  and `test/node/run.mjs` (URLs from the environment; embedded mode skipped
  with `SSDISKDB_EMBEDDED=0`).
- **Check:** `conformance/run.sh --local` (and `run.ps1 -Local`) → node
  41/41, shared 0 failing, exit 0. Also green against a hand-started
  `ssdiskdb start` on the default ports with only `SSDISKDB_URL`,
  `SSDISKDB_API_KEY` (and `SSDISKDB_OTHER_URL`) set. `cd sdk && npm test` →
  286/286.
- **Notes for next session:** the runner tests the **working copy** client
  (`sdk/` linked into `test/node/node_modules` with `npm install --no-save`);
  `CONFORMANCE_CLIENT=npm` uses npm 0.5.0, which lacks `rateLimit` (0.5.1,
  unreleased). `sdk/dist` was stale (built Dec 15): rebuild it
  (`cd sdk && npm run build`) before `--local`. Suites still disagree on
  `REDIS_URL`: `test/node/test.mjs` wants the server-ID login, while
  `test/python/run.py` and `test/node/shared.mjs` treat it as the main
  keyspace. The runner sets `SSDISKDB_REDIS_URL` (server ID) and copies it to
  `REDIS_URL`; sort this out in 2.2.

## 2026-12-16 · README: branch notice · office
- **Changed:** `README.md`: an "About this branch" box and section at the
  top (what 1.0.0 is, what stays and what changes, links to STATUS, the
  phases and the plan). The 0.5 content below is unchanged. Step 14.7 now
  removes this section before the merge into `main`.
- **Check:** every link in the new section resolves → OK.

## 2026-12-16 · Project manager set up · office
- **Changed:** `project-phases/` (README, STATUS, LOG, one file per phase;
  the step lists moved here from section I of the plan), root `CLAUDE.md`
  (agent rules), plan section I now points here.
- **Notes for next session:** start with step 2.1. Commit and push the
  Phase 0–1 work first.

## 2026-12-16 · Phase 1: Contract (steps 1.1–1.6) · office
- **Changed:** `proto/ssdiskdb/v1/data.proto` (now the source of
  `sdk/proto/ssdiskdb.proto`), `proto/ssdiskdb/v1/admin.proto` (39 RPCs),
  `api-spec/openapi.json`, `conformance/errors.md`,
  `sdk/scripts/{sync-proto,export-openapi,check-proto}.cjs`,
  `sdk/package.json` (build syncs the proto first),
  `sdk/tests/http-api.test.js` (served OpenAPI = checked-in file),
  `.github/workflows/ci.yml` (new `contract` job), `.gitignore`
  (`!proto/ssdiskdb/`; `*db/` was hiding it).
- **Check:** `cd sdk && npm run build && npm test` → 286/286 pass;
  `node scripts/sync-proto.cjs --check`, `embed-proto.cjs --check`,
  `export-openapi.cjs --check`, `check-proto.cjs` → all OK.
- **Notes for next session:** `buf` is not installed, so `check-proto.cjs`
  replaces `buf lint`. The `contract` CI job has not run on GitHub yet (it
  runs after a push). Found in 1.6: the dashboard's **remote sign-in**
  (login with a connection URI); added as step 7.5a. The catalog is 95 data
  + 17 maintenance operations.

## 2026-12-16 · Phase 0: Decisions (step 0.1) · office
- **Changed:** plan section J. All ten decisions recorded (J-9 and J-10 as
  defaults).
- **Check:** no question in J left without an answer → OK.

## 2026-12-16 · Audit and plan · office
- **Changed:** `docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md`
  (audit A–H, decisions J); removed old plans and specs, unused internal
  reports, leftover demo files and committed build files.
## 2026-12-21 — 9.2 Paths and config (home)

- Files: `cli/cmd/ssdiskdb/main.go`, `cli/cmd/ssdiskdb/main_test.go`, `cli/go.mod`, `project-phases/*`.
- Check: `cd cli; $env:GOCACHE='D:\\ssdiskdb\\.gocache'; go test ./...` — passed.
- Added the Go CLI command/help surface, version output, and config get/set with a user-scoped default path. Cobra remains blocked by unavailable module network; 9.1 is not ticked.
- Next: add Cobra when dependency access is available, then continue lifecycle integration.

## 2026-12-21 — 9.1 Go CLI skeleton (home)

- Files: `cli/cmd/ssdiskdb/main.go`, `cli/go.mod`, `cli/go.sum`, `project-phases/*`.
- Check: `cd cli; $env:GOCACHE='D:\\ssdiskdb\\.gocache'; go test ./...` — passed.
- Added Cobra command tree, golden help/version coverage, and placeholders for the complete 1.0 command surface. Cobra dependency fetched successfully after approval.
- Next: implement lifecycle commands in 9.3.

## 2026-12-21 — 9.3 Lifecycle (home)

- Check: Windows CLI start, health, status and stop for engine plus dashboard passed.
- Next: 9.4 Linux service integration.

