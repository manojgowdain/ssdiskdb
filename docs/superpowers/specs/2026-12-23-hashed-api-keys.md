# Hashed API keys: engine SQLite schema v2 (step 13.1)

Until now the engine's `ssdiskdb-config.sqlite` kept every API key in
plaintext (`servers.api_key`, schema v1, 0.5's format). Anyone who could read
the file could act as any application. Plan G.4 placed hashed keys in schema
v2 after the 1.0 cut-over: reversible, old column kept, a `down` script, and
the operator told first that 0.5 cannot read v2.

## Schema v2

`servers` gains two columns; nothing else changes (accounts, sessions, meta
and the control endpoint keep their v1 shape, so the dashboard's first-start
import reads v1 and v2 alike).

| Column | v2 content |
|---|---|
| `api_key` | kept, always `''` (the old column, for `down`) |
| `key_hash` | `sha256$<salt hex>$<digest hex>`: SHA-256 of a 16-byte random salt followed by the key |
| `key_hint` | the key's last 4 characters, to tell keys apart in listings |

A fast salted hash is enough: generated keys carry 128 random bits, and a
slow hash would cost every request.
Custom keys must already have 8 characters or more; a weak custom key is the
operator's choice.

## Who is at which version

- **New folders** are created at v2: secure by default, nothing to migrate.
- **Existing v1 files stay v1**, and work exactly as before, until the
  operator runs `migrate-config up`. At start the engine logs a warning that
  keys are in plaintext and names the command. Nothing migrates silently.
- A **v2 row with a plaintext `api_key`** and no hash (an older tool or a
  script wrote it) is still accepted, and is hashed at the next start.

## `ssdiskdb-server migrate-config up|down --path <folder> [--yes]`

- Without `--yes` it prints what it will do (0.5 cannot read v2; going down
  replaces keys) and exits with status 2.
- It refuses while a server runs on the folder: it connects to the control
  endpoint the running server records.
- It first writes a copy with `VACUUM INTO`:
  `ssdiskdb-config.sqlite.pre-v2.bak` (up) or `.pre-v1.bak` (down), with a
  number added when that name exists.
- **up**: adds the two columns, hashes each key, empties `api_key` and sets
  `user_version = 2`, in one transaction.
- **down**: a hash cannot be turned back into its key, so each server whose
  key is hashed gets a **new random key**, printed once; then the two columns
  are dropped (0.5 inserts four values) and `user_version = 1`.
- Running it at the version already reached does nothing.

## Showing keys

The admin API keeps its `Server.api_key` field (no proto change). With v2:

- `UpsertServer` and `ReissueServerKey` answer with the key itself: the only
  time it can be seen.
- `ListServers` answers `••••` and the hint. The dashboard already treats a
  key starting with `•` as hidden (the Connect page then shows a placeholder).

Dashboard: `POST /api/servers` with a generated key answers `{apiKey}` to an
admin (before: `OK`); the Allowed servers page shows a new or reissued key
once with "Copy it now: only a hash is stored", and never puts a masked key
into a connection URI. CLI: `server list` prints the masked key as is, and
says keys cannot be shown again; `--show-keys` cannot show them either.

## Tests

- Engine `auth::tests`: v1 corpus authentication unchanged; a new folder
  stores only hashes (no plaintext on disk, the key shown once, reissue
  replaces it, a plaintext row is accepted then hashed at start); up then
  down on the 0.5 corpus (old key works after up, a new key after down, the
  v1 shape takes a four-value insert).
- Dashboard: `TestImportSchemaTwo`, `Servers.test.tsx`.
- CLI: `TestServerListWithHashedKeys`; `cli/test-accounts.sh` against a real
  engine (41 checks).
- Playwright and the 12 conformance suites run against new (v2) and corpus
  (v1) folders respectively.
