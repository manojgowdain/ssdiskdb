# Encrypted secrets (step 13.3)

The engine keeps one kind of stored secret: the object storage credentials
of the backup manager, as JSON in `meta['backup-manager:settings']` of
`ssdiskdb-config.sqlite` (`storage.secretAccessKey` and, for temporary
credentials, `storage.sessionToken`). Until now they were plaintext. The
backup passphrase, the RESP password and TLS keys are not stored by the
engine (environment, configuration, files the operator provides), and the
dashboard stores password hashes only, so they are out of scope.

## Key file

- 32 random bytes as 64 hex characters, `ssdiskdb-secrets.key` in the data
  folder by default, created at the first start of a schema v2 folder (mode
  0600 on Unix, `create_new` so an existing file is never overwritten).
- `--secrets-key-file <file>` / `SSDISKDB_SECRETS_KEY_FILE` / TOML
  `secrets_key_file` puts it elsewhere, so a copy of the data folder (or of
  the SQLite file) does not carry the key.

## Format

`enc:v1:` + base64(12-byte random nonce || AES-256-GCM ciphertext), with the
field name as associated data, so a sealed value cannot be moved to another
field. `aes-gcm` is already used by encrypted backups. A value without the
prefix is plaintext and still read (rows written before 13.3).

## When values are sealed

Like 13.1, by schema version, so nothing changes for a 0.5 file:

- **Schema v2** (new folders, or after `migrate-config up`): the server loads
  (or creates) the key at start and gives it to the backup manager, which
  seals any plaintext values at once, seals new ones when storage is
  connected, and opens them only in memory to build the S3 client.
- **Schema v1:** no key; plaintext as before. A sealed value there (a v2 file
  moved down by hand) gives a clear error instead of sending the sealed text.
- `migrate-config up` seals (creating the key file), `migrate-config down`
  opens (it needs the same key file and refuses otherwise). Both take
  `--secrets-key-file`.
- A key file that is not 64 hex characters stops the server at start (named
  in the error). A missing key file is created; a different (valid) key does
  not stop the server either: backups to the bucket then fail with a message
  that names the key file, and the status shows it; reconnecting the storage
  stores the secret again under the current key.

The `pre-v2.bak` copy that `migrate-config up` keeps still holds plaintext
(API keys and the secret): the docs say to delete it once the server runs.

## Tests

`secrets::tests` (seal, open, field binding, wrong key named, bad key file),
`backup_manager_seals_the_storage_secret` (sealed on disk at start, plaintext
to trusted callers, error without a key, `open_stored`),
`auth::tests::migrate_seals_and_opens_the_storage_secret` (key file
elsewhere, down refuses another key), and `cli/test-backups.sh` against a
real engine and the S3 fixture: after `backups connect` the secret is in
neither the SQLite file nor its WAL, and the key file exists. That script and
`cli/test-accounts.sh` now run in the Playwright suite "cli: accounts and
backups scripts".
