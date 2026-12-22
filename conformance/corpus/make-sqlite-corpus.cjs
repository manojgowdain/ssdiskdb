#!/usr/bin/env node
// Writes the SQLite configuration corpus with the Node 0.5 ConfigStore (legacy/node-0.x/dist):
//
//   conformance/corpus/sqlite/v0.5-config.sqlite   an `ssdiskdb-config.sqlite` at schema v1 (user_version 1)
//
//   node conformance/corpus/make-sqlite-corpus.cjs [--force]
//
// Contents (the passwords are test data, listed in conformance/corpus/README.md):
//   admin         corpus-admin  / corpus-admin-pass    scrypt
//   sub-account   corpus-senior / corpus-senior-pass   scrypt, role senior
//   sub-account   corpus-junior / corpus-junior-pass   unsalted SHA-256 hex (pre-0.4), role junior
//   servers       app-a (allowed), ::1 (allowed), 10.0.0.5 (blocked), fixed API keys
//   meta          connection, backup-manager:settings, backup-manager:last-run, and the
//                 format markers a 0.5 folder carries
// The 1.0 dashboard must import these accounts (and Node 0.5 must keep signing them in):
// legacy/node-0.x/tests/config-store.test.js signs in with each one.
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const sdk = path.resolve(__dirname, "..", "..", "legacy", "node-0.x");
const dist = path.join(sdk, "dist", "cjs", "core");
if (!fs.existsSync(path.join(dist, "config-store.js"))) {
  console.error("legacy/node-0.x/dist is missing: run `cd legacy/node-0.x && npm run build` first");
  process.exit(2);
}
const { ConfigStore, CONFIG_DB_FILENAME, hashPassword } = require(path.join(dist, "config-store.js"));
const Database = require(require.resolve("better-sqlite3", { paths: [sdk] }));

/** Fixed times, so the rows hold the same numbers on every rebuild. */
const T = Date.UTC(2026, 11, 16, 12, 0, 0);

const ACCOUNTS = {
  admin: { username: "corpus-admin", password: "corpus-admin-pass" },
  senior: { username: "corpus-senior", password: "corpus-senior-pass", role: "senior" },
  junior: { username: "corpus-junior", password: "corpus-junior-pass", role: "junior", legacySha256: true },
};

const SERVERS = [
  { address: "app-a", apiKey: "ssdb_corpus_app_a_0000000000000001", status: "allowed" },
  { address: "::1", apiKey: "ssdb_corpus_ipv6_000000000000000002", status: "allowed" },
  { address: "10.0.0.5", apiKey: "ssdb_corpus_blocked_00000000000003", status: "blocked" },
];

const META = {
  connection: JSON.stringify({
    domain: "db.example.com", https: "proxy", publicPort: 443,
    redisHost: "redis.example.com", redisPort: 6379, grpcHost: "grpc.example.com",
  }),
  "backup-manager:settings": JSON.stringify({
    storage: {
      endpoint: "https://s3.eu-west-1.amazonaws.com", region: "eu-west-1", bucket: "corpus-bucket",
      prefix: "ssdiskdb/corpus", accessKeyId: "CORPUSACCESSKEYID", secretAccessKey: "corpus-secret-access-key",
    },
    schedule: { enabled: true, intervalMinutes: 60, keep: 3, upload: true },
  }),
  "backup-manager:last-run": String(T),
  legacy_leveldb_config_imported: String(T),
  namespace_prefix_v2: String(T),
  field_keys_v2: String(T),
};

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

async function main() {
  const outDir = path.join(__dirname, "sqlite");
  const out = path.join(outDir, "v0.5-config.sqlite");
  if (fs.existsSync(out)) {
    if (!process.argv.includes("--force")) {
      console.error(`${out} exists; pass --force to rebuild it`);
      process.exit(2);
    }
    fs.rmSync(out, { force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ssdiskdb-sqlite-corpus-"));
  try {
    const store = await ConfigStore.open(tmp);
    try {
      store.setAdmin(ACCOUNTS.admin.username, hashPassword(ACCOUNTS.admin.password));
      for (const a of [ACCOUNTS.senior, ACCOUNTS.junior]) {
        store.upsertSubaccount(a.username, a.legacySha256 ? sha256(a.password) : hashPassword(a.password), a.role, T);
      }
      for (const s of SERVERS) store.upsertServer(s.address, { apiKey: s.apiKey, status: s.status, registeredAt: T });
      for (const [key, value] of Object.entries(META)) store.setMeta(key, value);
    } finally {
      store.close();
    }
    // One self-contained file: leave WAL mode so no -wal/-shm files are needed. 0.5 turns WAL back on at open.
    const file = path.join(tmp, CONFIG_DB_FILENAME);
    const db = new Database(file);
    db.pragma("journal_mode = DELETE");
    const version = db.pragma("user_version", { simple: true });
    db.exec("VACUUM");
    db.close();
    if (version !== 1) throw new Error(`expected schema v1, got user_version ${version}`);
    fs.copyFileSync(file, out);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  console.log(`wrote ${path.relative(process.cwd(), out)} (schema v1)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
