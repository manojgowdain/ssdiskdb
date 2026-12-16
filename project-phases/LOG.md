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
