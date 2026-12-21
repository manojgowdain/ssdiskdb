# Phase 8: Frontend move (2 steps)

> Done 2026-12-21.

> **Performance (plan G.9).** In 8.2 also chart live operations/s, p50/p95/p99 latency, cache hit rate, CPU, resident RAM and disk read/write rates on the overview. Verify units, idle and disconnected states and compare with engine samples under load.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **8.1 UI moves.** `sdk/dashboard/ui` → `dashboard/web`, served with
  `go:embed`. The Node package builds from the new path (script).
  **Check:** the Go binary serves the UI; `cd sdk && npm run
  build:dashboard` still works; the embedded-UI CI check is green.
- [x] **8.2 Connect page for two listeners.** Show the engine address (apps)
  and the dashboard address separately; update `snippets.ts` and its tests.
  **Check:** `npm test` in `dashboard/web`.
