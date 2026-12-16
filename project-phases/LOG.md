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
