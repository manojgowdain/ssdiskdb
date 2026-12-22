# End-to-end tests for the whole project

One folder, one command, one report for **everything**: the Rust engine, the
Go dashboard and CLI, every SDK (Node 1.0, Node 0.x, Python, Go, Rust, Java)
and the conformance suites. Plan and rules:
[`docs/superpowers/plans/2026-12-22-playwright-e2e.md`](../docs/superpowers/plans/2026-12-22-playwright-e2e.md).

| Project | What it tests | Needs |
|---|---|---|
| `api` | The engine's HTTP API (`/v1`), Pub/Sub over HTTP (SSE, request/reply), the dashboard's JSON API | engine debug build, Go |
| `dashboard` | The dashboard in Chromium: sign-in, every page, the main flow on each page | same + Chromium |
| `suites` | Every existing suite, one Playwright test each: engine fmt/clippy/tests, each SDK's tests, dashboard vitest and Go tests, CLI tests and its end-to-end script, the 14 conformance suites | the toolchains; a suite whose tool is missing is **skipped** with the reason |

`api` and `dashboard` run against the real programs: `global-setup.ts`
starts `ssdiskdb-server` and `ssdiskdb-dashboard` on free ports in a
temporary folder, creates a test admin, signs in and allows a test app
server, and stops everything at the end. No real data folder is touched.

## Run

```bash
cd engine && cargo build -p ssdb-server && cd ..        # the engine under test
npm --prefix dashboard/web ci && npm --prefix dashboard/web run build   # once: the UI the dashboard embeds
cd playwright
npm ci
npx playwright install chromium                         # once
npm test                                                # everything
npm run test:api                                        # engine + dashboard HTTP APIs (seconds)
npm run test:ui                                         # dashboard in the browser (seconds)
SSDB_E2E_STACK=0 npx playwright test --project=suites   # all suites (long)
npx playwright test --project=suites --grep @python     # one area: @engine @sdk @node @python @go @rust @java @dashboard @cli @conformance
npm run report                                          # open the HTML report
```

Settings: `SSDB_ENGINE_BIN`, `SSDB_DASHBOARD_BIN` (binaries to test; by
default the engine debug build and a fresh `go build` of the dashboard),
`SSDB_E2E_WORKERS` (default 2), `SSDB_E2E_STACK=0` (do not start the stack),
`SSDB_E2E_VERBOSE=1` (print the programs' logs), `CONFORMANCE_MAVEN` (Maven
command for the Java suites).

## Adding a test

- A new engine route, header or status → `tests/api/`.
- A new dashboard page, form or button → `tests/dashboard/` (find elements by
  role and label, not CSS; `lib/dashboard.ts` fails a test on any console error).
- A new suite somewhere in the repository (a new SDK, a new test script) →
  one `suite(...)` line in `tests/suites/`.

**Rule:** whenever code changes, the tests here change in the same step (see
the plan). A known bug is recorded with `test.fixme` and a comment saying
what is wrong, never by deleting the test.
