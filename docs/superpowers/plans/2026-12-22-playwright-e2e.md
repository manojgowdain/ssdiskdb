# Playwright end-to-end tests: plan

Date: 2026-12-22. Status: P1–P4 done, P5–P6 to do.

## Goal

One browser-and-HTTP test suite, in `playwright/`, that starts the **real
programs** (the Rust engine `ssdiskdb-server` and the Go dashboard
`ssdiskdb-dashboard` with its embedded React UI) on free ports in a
temporary folder, and tests the whole project the way a person and an
application use it:

- the dashboard in a real browser (setup, sign-in, every page, the main
  flows on each page);
- the engine's public HTTP API (`/v1`), Pub/Sub over HTTP (publish,
  Server-Sent Events, request/reply), errors and authentication;
- later, the documentation site.

It is also **the one place that runs every test in the project** (the
user's request: "everything, SDKs, engine, a single folder of all test
cases"). The unit tests stay next to their code, because cargo, `go test`,
pytest and Maven need them there; the `suites` project runs each of them as
one Playwright test, so one command and one HTML report cover:

| Area | Suites |
|---|---|
| Engine | `cargo fmt --check`, clippy `-D warnings`, `cargo test --workspace` |
| SDKs | node-sdk, legacy node 0.x, python-sdk (mypy, pytest), go-sdk (vet, test), rust-sdk (fmt, clippy, codegen check, test), java-sdk (`mvn verify`) |
| Dashboard | web typecheck and vitest, Go vet and tests, legacy embedded UI is current |
| CLI | Go vet and tests, `cli/test-port.sh` (every `test/cli/*.sh` case against a throwaway engine and dashboard) |
| Conformance | the 14 suites of `conformance/run.mjs --rust`: node, shared, python(-grpc), python-shared(-grpc), go(-grpc), go-shared(-grpc), rust(-grpc), java(-grpc) |

A suite whose toolchain is missing is skipped with the reason, so the run
works on any machine; CI has every toolchain.

## Layout

```
playwright/
  package.json            @playwright/test, scripts: test, test:api, test:ui, report
  playwright.config.ts    projects "api" (no browser) and "dashboard" (Chromium)
  global-setup.ts         start engine + dashboard, create the admin, sign in, allow an app server
  global-teardown.ts      stop both processes, remove the temporary folder
  lib/stack.ts            find binaries, spawn, parse ports from the startup lines
  lib/env.ts              read the state global-setup wrote (.state/stack.json)
  lib/suite.ts            runs an existing suite as one test, output attached to the report
  lib/dashboard.ts        page fixture that fails on console errors; the page list
  tests/api/*.spec.ts     engine HTTP API, Pub/Sub over HTTP, dashboard JSON API
  tests/dashboard/*.spec.ts  sign-in, navigation, the flow on each page
  tests/suites/*.spec.ts  engine, SDKs, dashboard and CLI, conformance
  README.md               how to run locally, how to add a test
```

Test data: only throw-away values made in `global-setup.ts` (admin
`e2e-admin` with a fixed test password, app server `e2e-app` with a random
key). Nothing touches a real data folder.

## How the stack starts

Same as `dashboard/test-ui.py`, in Node:

1. Engine: `engine/target/debug/ssdiskdb-server --path <tmp>/engine --host
   127.0.0.1 --port 0 --grpc-port 0 --admin-port 0 --resp-port 0`. Its first
   stdout line gives `address=`, `grpc_address=`, `admin_address=` and
   `resp_address=`; the admin token is in `<tmp>/engine/admin.token`.
2. Dashboard: `ssdiskdb-dashboard --port 0 --data-dir <tmp>/dashboard
   --engine-admin 127.0.0.1:<admin> --engine-token-file <tmp>/engine/admin.token
   --engine-config-db <tmp>/absent.sqlite`. First stdout line ends with the
   setup token; stderr reports `url=http://…`.
3. `POST /api/setup` creates the admin; the cookie is saved as Playwright
   `storageState`, so dashboard tests start signed in (the setup and sign-in
   test uses a fresh context).
4. `POST /api/servers {address:"e2e-app", apiKey}` allows the app server the
   API tests use with `X-Server-Id` and `X-API-Key`.

Binaries come from `SSDB_ENGINE_BIN` / `SSDB_DASHBOARD_BIN`, or the default
build paths; global-setup builds the dashboard with `go build` when it is
missing (the UI must be built first: `npm --prefix dashboard/web run build`).

## Phases

- [x] **P1 Scaffold.** Folder, config, global setup/teardown, stack helper,
  README. Check: `npx playwright test --list` lists the tests.
- [x] **P2 API suite.** Health; `/v1` set/get/del/incr/expire round trip;
  wrong key and unknown server are rejected; binary and JSON values; lists,
  hashes, sorted sets; Pub/Sub publish → SSE, request/reply and its 503;
  dashboard JSON API (session, overview, operations). Check: `npm run test:api`.
- [x] **P3 Dashboard suite.** Setup screen and sign-in (wrong password, then
  right), sign-out; every page in the menu opens with its heading and no
  console errors; Operations runs `set` then `get`; Keys finds, adds, views
  and deletes a key; Allowed servers allows and removes a server; Pub/Sub
  publishes and the watch list receives it; Accounts creates and removes a
  read-only account, which then signs in and cannot write; Settings changes
  the theme. Check: `npm run test:ui`.
- [x] **P4 CI and every suite.** `tests/suites/` wraps every existing suite. Job `playwright` in `.github/workflows/ci.yml` on
  ubuntu-latest: build the engine and dashboard, install Chromium, run all
  projects, upload `playwright-report/` and traces on failure. Two steps:
  `api`+`dashboard`, then `suites` with `SSDB_E2E_STACK=0`.
- [ ] **P5 More coverage.** Redis protocol from the browser tests' side
  (a key written with RESP shows in Keys), backups page (create, list,
  download), Storage numbers move after writes, Connect snippets contain the
  real ports, mobile viewport project, Firefox and WebKit projects.
- [ ] **P6 Docs site.** Build `docs/` and check every page answers, internal
  links resolve and the search box works.

## Keeping the tests current (rule)

Whenever code changes, the Playwright tests change in the same step:

- a dashboard page, label, button or route changes → update or add the spec
  in `tests/dashboard/`;
- an engine HTTP route, header, status code or Pub/Sub behaviour changes →
  update or add the spec in `tests/api/`;
- a new feature with a user-visible surface → a new spec before the step is
  ticked;
- a removed feature → remove its spec in the same step.

Before ticking a step that changes the engine or the dashboard, run
`cd playwright && npm test` next to the conformance suites. Prefer roles and
labels (`getByRole`, `getByLabel`) over CSS selectors, so a restyle does not
break tests and a label change does.

## Found while building it (2026-12-22)

- The Go CLI's copy of the engine's Redis command list (`cli/internal/migrate/source.go`)
  was stale after 12.2/12.3 added XGROUP and friends: fixed, and its test's
  "unsupported command" example moved from XGROUP to FUNCTION.
- The dashboard's connection-URI sign-in accepts only `ssdiskdb://` and
  `ssdiskdb+https://`; the SDKs' `ssdiskdb+http://` and the placeholder's
  `ssdiskdb+grpc://` answer 400. Recorded as `test.fixme` in
  `tests/dashboard/auth.spec.ts`; not fixed (dashboard owner).
