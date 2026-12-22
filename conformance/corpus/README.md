# Corpus

Database folders written by Node 0.5, and their raw dumps. The Rust engine
must read every folder here and produce the same dump **byte for byte**;
then Node 0.5 must reopen a folder the Rust engine has written (the
rollback guarantee). See section G.5 ("Compatibility gate") of the plan.

| File | What |
|---|---|
| `make-corpus.cjs` | Writes a corpus folder with the working-copy engine (`legacy/node-0.x/dist`). |
| `dump-corpus.cjs` | Prints every LevelDB record as `key-hex<TAB>value-hex`, sorted. Copies the folder first, so it never changes the corpus. |
| `v0.5-basic/`, `v0.5-basic.dump` | Strings (every JSON type), hashes, sorted sets, TTL keys (expiring 2100-01-01), and two server namespaces (`app-a`, `::1`). Compacted into a snappy `.ldb` table. |
| `v0.5-full/`, `v0.5-full.dump` | Everything in basic, plus lists, sets, streams, JSON, geo, HyperLogLog, rate limits, bitmaps, names and values above U+FFFF, binary values, and legacy raw-JSON records (no envelope byte, written with `level` directly). Covers every prefix in `DATA_PREFIXES` plus `ttl/` and `zs:`. |
| `make-backups.cjs` | Writes `backups/` from a temporary copy of `v0.5-full` with the 0.5 CLI. |
| `backups/v0.5-full.plain.ssdbak` | `SSDBBAK1` backup, no compression (`ssdiskdb backup --no-compress`). |
| `backups/v0.5-full.gzip.ssdbak` | `SSDBBAK1` backup, gzip (the default). |
| `backups/v0.5-full.encrypted.ssdbak` | `SSDBBAK1` backup, gzip + AES-256-GCM (`--encrypt`). Passphrase below. |
| `backups/v0.5-full.jsonl` | JSON Lines export (`ssdiskdb export`). |
| `make-sqlite-corpus.cjs` | Writes `sqlite/v0.5-config.sqlite` with the 0.5 `ConfigStore`. |
| `sqlite/v0.5-config.sqlite` | An `ssdiskdb-config.sqlite` at schema v1 (journal mode `delete`, one file): accounts, servers and meta keys below. `legacy/node-0.x/tests/config-store.test.js` signs in with each account. |

```sh
cd legacy/node-0.x && npm run build && cd ..
for kind in basic full; do
  node conformance/corpus/make-corpus.cjs $kind --force
  node conformance/corpus/dump-corpus.cjs conformance/corpus/v0.5-$kind > conformance/corpus/v0.5-$kind.dump
done
node conformance/corpus/make-backups.cjs --force
node conformance/corpus/make-sqlite-corpus.cjs --force
```

**Backup passphrase** (test data, not a secret): `ssdiskdb-corpus-passphrase-v1`

```sh
node legacy/node-0.x/dist/cjs/cli/index.js verify conformance/corpus/backups/v0.5-full.gzip.ssdbak
SSDISKDB_BACKUP_PASSPHRASE=ssdiskdb-corpus-passphrase-v1 \
  node legacy/node-0.x/dist/cjs/cli/index.js verify conformance/corpus/backups/v0.5-full.encrypted.ssdbak
```

The committed folders and dumps are the reference. A rebuild is not
byte-identical (format markers hold the time they were written), so rebuild
only on purpose and commit each folder together with its new dump.

Never open a corpus folder in place with the engine: the TTL sweep and the
format upgrades write to it. Copy it first, as `dump-corpus.cjs` does.

## SQLite corpus accounts (test data, not secrets)

| Account | Password | Role | Stored hash |
|---|---|---|---|
| `corpus-admin` | `corpus-admin-pass` | admin | scrypt |
| `corpus-senior` | `corpus-senior-pass` | senior | scrypt |
| `corpus-junior` | `corpus-junior-pass` | junior | unsalted SHA-256 hex (before 0.4); replaced by scrypt at the first sign-in |

Servers: `app-a` and `::1` allowed, `10.0.0.5` blocked, with fixed
`ssdb_corpus_…` API keys. Meta keys: `connection`,
`backup-manager:settings` (S3 storage and an hourly schedule),
`backup-manager:last-run`, and the format markers `legacy_leveldb_config_imported`,
`namespace_prefix_v2` and `field_keys_v2`.
