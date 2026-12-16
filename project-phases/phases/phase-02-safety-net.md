# Phase 2: Safety net (7 steps)

> Done 2026-12-16.

> Steps of the 1.0.0 build. Rules: [../README.md](../README.md). Current position: [../STATUS.md](../STATUS.md).
> Background for every step: [the audit and architecture](../../docs/superpowers/plans/2026-12-16-ssdiskdb-1.0.0-rust-engine.md).

- [x] **2.1 Conformance runner.** `conformance/run.sh` (and `run.ps1`):
  takes `SSDISKDB_URL` and `SSDISKDB_API_KEY`, and runs
  `test/node`, `test/shared` against them.
  **Check:** green against `ssdiskdb start` (Node 0.5).
- [x] **2.2 More languages in the runner.** Add `test/python`, `test/go`,
  Bun and Deno to the runner.
  **Check:** all green against Node 0.5.
- [x] **2.3 Corpus, part 1.** `conformance/corpus/make-corpus.cjs` writes a
  folder with strings, hashes, sorted sets, TTL keys and two server
  namespaces. `dump-corpus.cjs` prints `key-hex<TAB>value-hex`, sorted.
  **Check:** `corpus/v0.5-basic/` and `v0.5-basic.dump` exist; dumping
  twice gives identical output.
- [x] **2.4 Corpus, part 2.** Add lists, sets, streams, JSON, geo, pf, rate
  limits, keys with characters above U+FFFF, binary values and legacy
  raw-JSON records (written with the `level` package directly).
  **Check:** `v0.5-full.dump` covers every prefix in `DATA_PREFIXES` plus
  `ttl/` and `zs:`.
- [x] **2.5 Backup corpus.** From `v0.5-full`: a plain, a gzip and an
  encrypted `SSDBBAK1` backup, and a JSON Lines export. Passphrase in
  `corpus/README.md`.
  **Check:** `ssdiskdb verify` passes on all three.
- [x] **2.6 SQLite corpus.** `make-sqlite-corpus.cjs`: config files at
  schema v1 with an admin, two sub-accounts, a legacy SHA-256 password,
  allowed and blocked servers, the `connection` and `backup-manager:*` meta
  keys.
  **Check:** Node 0.5 signs in with each corpus account (a test in
  `sdk/tests/config-store.test.js`).
- [x] **2.7 Upgrade runbook.** `docs/content/guides/upgrade-to-1.0.mdx`
  (draft, not linked yet): back up, stop, copy the folder, verify, and the
  rollback steps.
  **Check:** `cd docs && npm run build` passes.
