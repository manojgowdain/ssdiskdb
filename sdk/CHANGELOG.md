# Changelog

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
