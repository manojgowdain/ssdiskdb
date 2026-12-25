# Changelog

## 0.5.1 (unreleased)

### Added

- Rate limiting: `rateLimit(key, { limit, period, burst?, cost? })` counts a request
  against a GCRA token bucket and answers `{ allowed, limit, remaining, retryAfter,
  resetAfter }` (milliseconds). One atomic step per key; a refused call writes nothing.
  Available over HTTP (`POST /v1/rateLimit`), gRPC `Call`, `ssdiskdb db call`, the
  remote clients, Python (`rate_limit`, 0.2.0) and Go (`RateLimit`, v0.2.0). Keys
  have the new type `"ratelimit"`. `stats()` adds `rateLimits: { checks, refused }`;
  the dashboard shows rate-limit keys on Keys and a Rate limits panel on the Overview
  (most refused keys from `GET /api/ratelimits`, signed-in local sessions only).
- Remote client (`ssdiskdb://`): `requestTimeoutMs` now bounds every HTTP call, as it
  already did over gRPC.

### Fixed

- Redis protocol: a field added to an expiring hash or sorted set could stay forever, and
  `TTL` then answered -1. It happened when an earlier added field had landed a millisecond
  after the others.
- Remote client (`ssdiskdb://`) behind an HTTPS proxy: a server whose proxy redirects
  `http://` to `https://` answered every call with "RPC server error: Not Found" and
  "Heartbeat server error: Not Found", while `connect()` succeeded. `fetch` follows the
  redirect but turns the POST (`/api/rpc`, `/api/heartbeat`) into a GET without its body;
  only the GET handshake got through. The client now never follows redirects
  (`redirect: "manual"`) and fails at `connect()` with "The server redirected … connect with
  ssdiskdb+https://…". Test: `tests/remote-redirect.test.js`.

- gRPC from Deno (JSR): `connect("ssdiskdb+grpc://…")` failed with "SSDiskDB
  protobuf schema is missing from this installation", because the schema was
  looked up as a file through `__dirname`, which Deno does not have, and a JSR
  package has no files to read. The gRPC client and server now use the schema
  embedded in `core/grpc/proto-schema.generated.ts` (written by
  `scripts/embed-proto.cjs`), so no file is read on any runtime. CI now runs a
  Deno client over gRPC.

### Changed

- `ssdiskdb server list` shortens API keys (`ssdb_…81e2`); `--show-keys` prints
  them in full. Scripts that read keys from its output need `--show-keys`.
- Dashboard, Connect page: "Fill in the API key" starts unticked, so the key is
  not on screen (or in a screen share) until you ask for it.
- `ssdiskdb --help` says that `scan` prints storage keys with their type prefix.

## 0.5.0 (2026-12-16)

Persistent Storage. Intelligent Caching.

### Added

- Native API class: `new SSDiskDB(path?, options?)` is the default export and
  opens the database lazily; `SSDiskDB.connect` is `connect`.
- Sorted-set score index (`zs:` rows) and `zrevrange`, `zrangebyscore`,
  `zrevrangebyscore`, `zrevrank`, `zcount`, `zincrby`, `zremrangebyscore`,
  `{ withScores }`. Existing databases are indexed once on open.
- `atomic({ checks, operations })` and `cas()`: all-or-nothing conditional
  writes to string keys and hash fields in one LevelDB batch.
- `scanKeys({ cursor, match, count, type })`.
- Cache: `policy: "lfu"`, `maxBytes`, `negativeTtl`, `admission: "second-hit"`,
  `cacheWarm`, `cacheInvalidate`, `cacheStats`.
- Backups: `backup`, `restore` (verified first; replace or merge),
  `exportData`/`importData` (JSON Lines), scheduled backups with retention,
  gzip and AES-256-GCM; `verifyBackup`.
- Storage: `storage.durability: "sync"`, read-only mode (`storage.readOnly`,
  `setReadOnly`), `health`, `info`, `checkIntegrity({ repair })`, `compact`,
  LevelDB tuning options.
- Monitoring: per-operation p50/p95/p99 latency and errors in `stats()`,
  `metricsText()` and `GET /metrics` (Prometheus; admin session or
  `SSDISKDB_METRICS_TOKEN`).
- Redis protocol: RESP2 and RESP3 (`HELLO 3`); sign-in as a server ID with
  `redis://<server-id>:<api-key>@host`, which opens that server ID's namespace
  (a wrong key answers `WRONGPASS`); `WATCH`/`UNWATCH` with `MULTI`/`EXEC`
  isolated from other connections; `SUBSCRIBE`, `PSUBSCRIBE` and `PUBSUB`;
  blocking `BLPOP`, `BRPOP`, `BLMOVE`, `BZPOPMIN`, `BZPOPMAX` and `XREAD BLOCK`;
  streams (`XADD`, `XRANGE`, `XREVRANGE`, `XLEN`, `XDEL`, `XTRIM`, `XREAD`),
  geospatial and `PF*` commands, `JSON.SET`/`GET`/`DEL`; string, hash, list,
  set and sorted-set commands with Redis's options (`EXPIRE NX/XX/GT/LT`,
  `ZADD` flags, set algebra, `LMOVE`, `LPOS`, `GETEX`, `COPY` and more);
  integer `SCAN` cursors; `CONFIG GET`, `RESET`; back-pressure for long
  pipelines. node-redis 6, ioredis, connect-redis and redis-py work with their
  default settings. Unsupported commands are counted in
  `stats().unsupportedCommands`.
- HTTP API under `/v1`: `POST /v1/<operation>` for every operation, `GET` for
  those that only read, `GET`/`PUT`/`DELETE /v1/kv/<key>`, `GET /v1` and an
  OpenAPI 3.1 description at `/v1/openapi.json`. Sign in with Basic
  authentication (`curl -u <server-id>:<api-key>`), a Bearer token or
  `X-API-Key`.
- Python client (`python-sdk/`) and Go client (`go-sdk/`).
- `ssdiskdb+https://` connection addresses.
- Background service: `ssdiskdb service install|status|start|stop|restart|logs|url|uninstall`
  with systemd (Linux), launchd (macOS) or a hidden sign-in entry with a
  supervisor (Windows). It opens a Redis port with a generated password unless
  `--no-redis`. The installers `install.sh` and the new `install.ps1` set it up.
- Backup management: `ssdiskdb backups` and the dashboard's Backups page:
  create (optionally encrypted), download, upload, restore (with an automatic
  `before-restore-*` safety copy, encrypted like the backup), delete, a
  schedule that keeps the newest N, and copies in AWS S3, Cloudflare R2 or any
  S3-compatible storage (Signature Version 4, no SDK dependency).
- `ssdiskdb usage` and the dashboard's Storage page: size by type, namespace
  and key, files on disk, free space and expiry.
- Dashboard redesign: light and dark themes, accent colours and density;
  Overview widgets that can be moved, resized and hidden; expiry shown and set
  for every key, in bulk too; Storage, Backups and Connect pages; maintenance
  (compact, check, read-only, clear cache) for the admin.
- CLI: `info`, `health`, `check`, `compact`, `readonly`, `repair`, `backup`,
  `verify`, `restore`, `export`, `import`, `scan`, `migrate commands|redis|verify`;
  `start` flags `--durability`, `--read-only`, `--cache-policy`,
  `--cache-max-bytes`, `--backup-dir`, `--backup-interval`, `--backup-keep`.

### Changed

- Equal sorted-set scores order by member bytes (Redis order) instead of
  `localeCompare`.
- `hmset` writes all fields in one batch; `hmget` reads them in one call.
- RESP `HSET` returns the number of new fields; RESP arguments that are not
  valid UTF-8 are stored as raw bytes.
- `/health` checks storage and returns 503 when it fails.
- `flush()` deletes in bounded batches.

### Fixed

- HTTP request bodies were decoded chunk by chunk, so a large body could
  damage a multi-byte character split between two chunks.
- A hash field named `__proto__` was missing from `hgetall`.
- Remote `getAllKeysPage` dropped `expiresAt`.
- A Redis client that reset its connection crashed the server process
  (unhandled `ECONNRESET` on RESP sockets).
- `zrem` left the member's TTL index row behind.
- Namespaced (remote) clients now refuse any catalog operation that lacks a
  namespace mapping instead of reaching the whole keyspace.

## 0.4.1

### Added

- Dashboard Pub/Sub page: a live feed of published messages for a channel
  pattern (newest first, pause and clear), the channels with their subscriber
  counts, and a Publish form for admin and senior accounts. It uses
  `GET /api/pubsub/events` (server-sent events), `GET /api/pubsub/channels` and
  `POST /api/pubsub/publish`. Pub/Sub is in-process, so the page explains that a
  remote connection has none.
- `ssdiskdb start --cache ENTRIES` (or `SSDISKDB_CACHE_ENTRIES`, for Docker)
  keeps up to that many hot records in the in-memory LRU cache. A CLI server had
  no way to enable it, so the Overview always showed the cache as off.
- Dashboard Overview is a live dashboard: summary tiles (keys, operations per
  second with a trend line, reads, writes, cache hit rate), a throughput chart
  of reads, writes and deletes per second over the last 2 minutes (hover or
  arrow keys read the values; "Show table" lists them), keys by type and by
  namespace, and storage and expiry counters. It updates every 2 seconds and
  can be paused. `GET /api/overview` counts distinct keys by type and
  namespace; a hash or sorted set counts once.
- Dashboard Keys page: numbered pages (‹ 1 2 3 ›) with a "Showing 1–50 of 71
  keys" count and a rows-per-page choice (25, 50, 100, 200), and a Reload
  button. They replace "Load more". `GET /api/keys?page=N&limit=M` answers with
  `total` and `exact`; counting stops at 10,000 matches, and the page shows
  "10,000+".

### Changed

- The npm description now describes the package (it said "Promise-based SSDB
  client"). The README links the docs, <https://ssdiskdb.js.org>, and the
  guide for AI agents, <https://ssdiskdb.js.org/ai/>.

### Fixed

- The docs example on the in-memory cache page, `cache: { maxEntries: 10_000 }`,
  left the cache off: it needs `enabled: true`.
- `rename` and `renamenx` of a missing key over gRPC report "ERR no such key".
  They reported "Internal database error".
- `xread` over HTTP RPC and gRPC names each stream as the caller did. It
  returned the internal `client:<server-id>:` name.
- The `getAllKeysPage` search, which the dashboard's key search uses, finds
  hashes and sorted sets whose names contain `:`. A search for `app:` missed
  the hash `app:user`, which is stored as `h:app%3Auser:<field>`.

## 0.4.0

0.4.0 has breaking changes. Back up the database folder before you first open it
with 0.4. The README section
[Upgrading to 0.4](README.md#upgrading-to-04) has the upgrade steps.

### Breaking changes

- **Client-side encryption is removed.** The `encryptionKey` option and the
  `ssdiskdb+encry://` / `ssdiskdb+grpc+encry://` URIs now throw. Values that 0.3
  encrypted throw `LegacyEncryptedValueError` when read. To keep them, read them
  with 0.3 and the original key, then write them again.
- **There is no built-in login.** A new database has no dashboard account. Create
  one with `ssdiskdb credentials`, with the one-time setup link that `ssdiskdb start`
  prints, or with `SSDISKDB_USERNAME`/`SSDISKDB_PASSWORD`. The old `manoj`/`manoj`
  login no longer exists.
- **Remote callers are always namespaced.** A caller that names no server ID (or
  names `Local`) is identified by its IP address and scoped to `client:<IP>:`. No
  remote identity reaches the root keyspace any more. In 0.3, an IP-registered key
  could reach root data, or another tenant's data, by choosing its `X-Server-Id`.
- **Namespaces are encoded.** `%` and `:` in a server ID are percent-encoded in its
  `client:<id>:` prefix, so `ten:b` can no longer read keys that tenant `ten`
  wrote under `b:`. Keys of IDs that contain `:` or `%` are moved once on open.
- **Hash and sorted-set keys are re-encoded.** The name is escaped
  (`h:<escaped name>:<field>`), so `hset("a:b", "c")` and `hset("a", "b:c")` are
  now different records, and `hgetall("profile")` no longer returns the fields of
  `profile:1001`. 0.3 keys are rewritten once on open. Keys whose name contained
  `:` are listed in `ssdiskdb-migration-field-keys.json` in the database folder.
  The rewrite is recorded in LevelDB, in the same write as the keys, so it never
  runs twice, even if `ssdiskdb-config.sqlite` is lost.
- `del()`/`unlink()` delete a key of any type, and return `0` for a missing key.
  `hdel()`/`zdel()` return `0` for a missing field or member, and remove the
  field's TTL index entry.
- `exists()`, `expire()`/`pexpire()`/`expireat()`, `ttl()`/`pttl()`, `persist()` and
  `rename()`/`renamenx()` act on a key of any type, not only strings. A hash's or
  sorted set's TTL is the time until its last field expires. `rename()` replaces
  whatever the destination held, of any type.
- `incr`/`decr`/`incrby`/`decrby`/`hincrby` refuse non-integer stored values and
  amounts, and refuse results beyond ±(2^53 − 1). The stored value is left as it
  was. 0.3 overwrote such values, or concatenated strings.
- Sorted-set scores must be finite numbers. Geo coordinates must be in the Redis
  range: longitude ±180, latitude ±85.05112878. Bit offsets must be below
  `limits.maxBitOffset`, which defaults to 2^26.
- Inside `multi()`, every write is queued and resolves to `"QUEUED"`. In 0.3 only
  `set`, `del` and `incr` were queued, and `incr` answered `0`. A local MULTI no
  longer captures writes from remote clients or other transports.
- Stream IDs are validated and monotonic. An explicit ID must be greater than the
  last entry's, and `xread` returns only entries after the given ID.
- RESP `TTL` answers in seconds, as Redis does. `ZRANK` for a missing member
  answers nil. RESP `SET ... NX` no longer overwrites an existing key.
- Usernames for new dashboard accounts may only use letters, digits, `.`, `_`,
  `@` and `-`. Server IDs must be IP addresses or 1 to 128 letters, digits, `.`,
  `_` and `-`, and `local` is reserved. Existing entries keep working.

### Security

- JSON paths are validated. `__proto__`, `constructor` and `prototype` segments
  are refused, which closes a prototype-pollution path in `jsonset`.
- The dashboard is a React app that renders server addresses, keys and usernames
  as text. This fixes stored XSS through crafted server IDs and usernames.
- State-changing dashboard APIs refuse cross-site browser requests, based on the
  `Origin` and `Sec-Fetch-Site` headers. This closes the CSRF path.
- Dashboard passwords are salted scrypt hashes. 0.3 SHA-256 hashes still sign in,
  and are upgraded at that sign-in.
- After 5 failed sign-ins for one username from one address within 15 minutes,
  sign-in answers `429` with `Retry-After`.
- A stored password hash whose scrypt parameters need more than 64 MiB is
  refused, so a tampered config file cannot make a sign-in allocate large
  amounts of memory.
- The RESP listener closes a connection that sends an HTTP request line or
  `Host:` header, before anything it sent runs. Without this, a web page could
  POST commands to a loopback listener (the cross-protocol attack Redis blocks).
- `ssdiskdb start --tls-key FILE --tls-cert FILE` serves the dashboard over HTTPS
  and gRPC over TLS. Session cookies carry `Secure` over HTTPS.

### Added

- Accounts, allowed servers and dashboard sessions live in
  `ssdiskdb-config.sqlite` in the database folder. They are imported once from
  0.3's LevelDB `config:*` keys. Dashboard sessions survive a server restart.
- The CLI works while `ssdiskdb start` runs on the same folder. Configuration
  commands write the SQLite file, and data commands are forwarded to the running
  server over a token-protected loopback channel.
- One service layer runs the whole operation catalog for the HTTP RPC, a generic
  gRPC `Call` RPC and the CLI. Every catalog method works over gRPC and the
  remote HTTP transport, except MULTI and Pub/Sub, which are local-only. The
  HTTP transport keeps `Buffer` and `undefined` values intact.
- `set()` options `nx`, `xx`, `keepTtl` and `get`. RESP `SET` supports
  `NX|XX`, `GET` and `EX|PX|KEEPTTL`, and adds `MSET`, multi-pair `ZADD` and
  inline commands. `SUBSCRIBE` answers a clear error.
- `keys()`, `dbsize()`, `randomkey()` and `type()` cover every data type. A remote
  client lists its own namespace.
- `del(key, { type })` and `unlink(key, { type })` delete only one type of a name.
  The dashboard's row Delete uses it, so deleting a string row keeps a list of the
  same name.
- `parseStreamId()`, `<ms>-*` stream IDs, and `(` exclusive `xrange` bounds.
- `connect({ limits: { maxBitOffset } })`.
- `subscribe()` resolves to a handle that removes only its own listener.
  `unsubscribe(channel)` removes every listener for the channel and returns the
  count.
- `pfmerge` keeps the destination's members and TTL.
- The dashboard can delete keys of every type. A hash or sorted-set row deletes
  just that field or member.
- `ssdiskdb ttl|expire|persist` accept flags in any position, and work against
  `--remote`/`--grpc` servers like `db call`.

### Fixed

- Malformed JSON request bodies get `400` on every dashboard endpoint. Some
  endpoints answered `500`.
- A root `jsondel` no longer leaves a stale cached value. Deleting an array
  element removes it instead of leaving `null`.
- The npm `module` field points at `dist/esm/core/index.js`.
- `type()` and `exists()` no longer delete an expired record outside its key
  lock, which could race a concurrent write of the same key.
- gRPC peer addresses are parsed correctly, so IP-registered callers are
  recognised over gRPC.
- `ssdiskdb --version` prints the installed version. It printed `0.0.0`
  when run through the npm bin link.
- `docker-install.sh` no longer passes `--no-panic` to `docker compose build`,
  which made the script fail before it started the stack. The admin-account
  command it prints now runs the CLI at its real path.

### Infrastructure

- The repository is split into `sdk/` (the package, CLI and dashboard) and
  `docs/` (a Docusaurus site at <https://ssdiskdb.js.org>).
- GitHub Actions run CI across Node 20.19 and 22 on Linux and Windows. They also
  run dashboard UI tests, Deno checks, a docs build and a Docker persistence
  check. Further workflows handle docs deployment, tagged releases (npm with
  provenance, JSR and GHCR), CodeQL and Dependabot.
- `deno.json` sets `"nodeModulesDir": "none"`. Running `deno publish`,
  `npx jsr publish` or `deno check` inside `sdk/` no longer replaces npm's
  `node_modules` packages with links to Deno's own copies.
