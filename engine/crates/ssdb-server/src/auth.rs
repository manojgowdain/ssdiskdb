//! API key authentication against the engine-owned SQLite configuration.
//!
//! Schema v1 is 0.5's: `servers.api_key` holds each key in plaintext. Schema
//! v2 (step 13.1) adds `key_hash` (`sha256$<salt hex>$<digest hex>`) and
//! `key_hint` (the key's last 4 characters) and leaves `api_key` empty, so the
//! file no longer holds usable keys. New folders start at v2; an existing v1
//! file stays v1 until `ssdiskdb-server migrate-config up` (0.5 cannot read
//! v2), and `migrate-config down` goes back. Design:
//! `docs/superpowers/specs/2026-12-23-hashed-api-keys.md`.
use crate::access::{Caller, Rules};
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::Path,
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicI64, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
pub(crate) const FILE: &str = "ssdiskdb-config.sqlite";
/// The newest configuration schema this engine writes.
pub const SCHEMA: i64 = 2;
/// What a hashed key looks like in listings: never usable as a key.
const MASK: &str = "••••";

const V1_TABLES: &str = "CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE admin_account(id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL,password_hash TEXT NOT NULL,updated_at INTEGER NOT NULL);
    CREATE TABLE subaccounts(username TEXT PRIMARY KEY,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('junior','senior')),created_at INTEGER NOT NULL);
    CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,username TEXT NOT NULL,role TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE INDEX sessions_expires_at ON sessions(expires_at);
    CREATE TABLE control_endpoint(id INTEGER PRIMARY KEY CHECK(id=1),pid INTEGER NOT NULL,host TEXT NOT NULL,port INTEGER NOT NULL,token TEXT NOT NULL,started_at INTEGER NOT NULL);
    INSERT INTO meta VALUES ('legacy_leveldb_config_imported','1'),('namespace_prefix_v2','1'),('field_keys_v2','1');";

/// How often a request looks for changes another program made to the file.
const RECHECK_MS: u64 = 1000;

/// A registered key as requests check it: never the key itself.
enum StoredKey {
    /// Schema v2.
    Hashed { salt: Vec<u8>, digest: Vec<u8> },
    /// SHA-256 of a plaintext key: schema v1, or a v2 row an older tool wrote
    /// after start-up.
    Plain([u8; 32]),
    /// Nothing matches: no key, or a hash that cannot be read.
    Unusable,
}

impl StoredKey {
    fn new(hash: &str, plain: &str) -> Self {
        if hash.is_empty() {
            return if plain.is_empty() {
                Self::Unusable
            } else {
                Self::Plain(Sha256::digest(plain.as_bytes()).into())
            };
        }
        let mut parts = hash.split('$');
        let (Some("sha256"), Some(salt), Some(digest), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Self::Unusable;
        };
        match (unhex(salt), unhex(digest)) {
            (Some(salt), Some(digest)) => Self::Hashed { salt, digest },
            _ => Self::Unusable,
        }
    }

    /// Constant-time in the key.
    fn matches(&self, key: &str) -> bool {
        match self {
            Self::Hashed { salt, digest } => bool::from(salted(salt, key).ct_eq(digest.as_slice())),
            Self::Plain(digest) => bool::from(Sha256::digest(key.as_bytes()).ct_eq(digest)),
            Self::Unusable => false,
        }
    }
}

/// One row of `servers`, ready to check requests against.
struct Registration {
    key: StoredKey,
    allowed: bool,
    rules: Rules,
}

/// Every registration by address.
type Registry = HashMap<String, Registration>;

/// Engine configuration database.
///
/// Requests are checked against a copy of `servers` in memory (step 18.3).
/// Every change made here drops that copy first, so the next request reads
/// the result of the change. A change another program makes to the file is noticed
/// within [`RECHECK_MS`], with SQLite's `data_version`.
pub struct AuthStore {
    db: Mutex<Connection>,
    /// `None`: read it from the database before the next check.
    registry: RwLock<Option<Arc<Registry>>>,
    /// SQLite's `data_version` when the registry was read.
    data_version: AtomicI64,
    opened: Instant,
    /// When `data_version` was last compared, in ms since `opened`.
    checked: AtomicU64,
    /// Schema v2: keys are stored hashed.
    hashed: bool,
    /// Per-key request limits (step 13.4): the GCRA arrival time of each
    /// limited server ID, in memory (a restart starts every limit afresh).
    limits: Mutex<HashMap<String, f64>>,
}

/// A salted SHA-256 of an API key. Generated keys carry 128 random bits, so a
/// fast hash is enough; a slow one would cost every request.
pub(crate) fn hash_key(key: &str) -> Result<String> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt)?;
    Ok(format!(
        "sha256${}${}",
        hex(&salt),
        hex(&salted(&salt, key))
    ))
}

fn salted(salt: &[u8], key: &str) -> [u8; 32] {
    let mut digest = Sha256::new();
    digest.update(salt);
    digest.update(key.as_bytes());
    digest.finalize().into()
}

fn hint(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    chars[chars.len().saturating_sub(4)..].iter().collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    (text.len() % 2 == 0)
        .then(|| {
            (0..text.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
                .collect()
        })
        .flatten()
}

fn has_column(db: &Connection, name: &str) -> Result<bool> {
    let names: Vec<String> = db
        .prepare("SELECT name FROM pragma_table_info('servers')")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(names.iter().any(|n| n == name))
}

/// Schema v2 files written before step 13.2 have no `scopes` column yet.
fn add_scopes_column(db: &Connection) -> Result<()> {
    if !has_column(db, "scopes")? {
        db.execute_batch("ALTER TABLE servers ADD COLUMN scopes TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// Hashes the plaintext keys of a v2 file (rows written by an older tool) and
/// empties their `api_key`. Returns how many it hashed.
fn hash_plaintext_rows(db: &Connection) -> Result<usize> {
    let rows: Vec<(String, String)> = db
        .prepare("SELECT address,api_key FROM servers WHERE key_hash='' AND api_key<>''")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (address, key) in &rows {
        db.execute(
            "UPDATE servers SET key_hash=?1,key_hint=?2,api_key='' WHERE address=?3",
            (hash_key(key)?, hint(key), address),
        )?;
    }
    Ok(rows.len())
}

impl AuthStore {
    /// Open the configuration database (schema v1 or v2), creating schema v2
    /// for a new file.
    pub fn open(folder: &Path) -> Result<Self> {
        let path = folder.join(FILE);
        let fresh = !path.exists();
        let db = Connection::open(&path)?;
        let version: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if !fresh && !(1..=SCHEMA).contains(&version) {
            return Err(format!(
                "Unsupported configuration database version {version}; expected 1 or 2"
            )
            .into());
        }
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", true)?;
        if fresh {
            db.execute_batch(&format!(
                "BEGIN; {V1_TABLES}
                CREATE TABLE servers(address TEXT PRIMARY KEY,api_key TEXT NOT NULL DEFAULT '',status TEXT NOT NULL CHECK(status IN ('allowed','blocked')),registered_at INTEGER NOT NULL,key_hash TEXT NOT NULL DEFAULT '',key_hint TEXT NOT NULL DEFAULT '',scopes TEXT NOT NULL DEFAULT '');
                PRAGMA user_version={SCHEMA}; COMMIT;"
            ))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            }
        }
        let hashed = fresh || version == 2;
        if hashed {
            add_scopes_column(&db)?;
            let n = hash_plaintext_rows(&db)?;
            if n > 0 {
                tracing::info!(keys = n, "hashed API keys found in plaintext");
            }
        } else {
            tracing::warn!(
                "API keys are stored in plaintext (configuration schema v1). Stop the server and run \
                 `ssdiskdb-server migrate-config up --path <folder>` to store only their hashes; \
                 SSDiskDB 0.5 cannot read the result"
            );
        }
        let store = Self {
            db: Mutex::new(db),
            registry: RwLock::default(),
            data_version: AtomicI64::new(0),
            opened: Instant::now(),
            checked: AtomicU64::new(0),
            hashed,
            limits: Mutex::default(),
        };
        store.registry()?;
        Ok(store)
    }

    /// The database, for a change to `servers`: drops the copy in memory, and
    /// requests that need it wait until the change is done (or has failed).
    fn lock_to_change(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        let db = self.lock()?;
        *self.registry.write().map_err(|_| "Registry poisoned")? = None;
        Ok(db)
    }

    /// Reads every registration into memory. Call it with the database locked.
    /// If it fails, the next request tries again instead of trusting the old copy.
    fn reload(&self, db: &Connection) -> Result<Arc<Registry>> {
        let mut current = self.registry.write().map_err(|_| "Registry poisoned")?;
        *current = None;
        // Read first: a change in between is then seen as new at the next check.
        let version = db.pragma_query_value(None, "data_version", |r| r.get(0))?;
        let mut query = db.prepare(if self.hashed {
            "SELECT address,api_key,status,key_hash,scopes FROM servers"
        } else {
            "SELECT address,api_key,status,'','' FROM servers"
        })?;
        let mut rows = query.query([])?;
        let mut registry = Registry::new();
        while let Some(row) = rows.next()? {
            let (plain, hash): (String, String) = (row.get(1)?, row.get(3)?);
            registry.insert(
                row.get(0)?,
                Registration {
                    key: StoredKey::new(&hash, &plain),
                    allowed: row.get::<_, String>(2)? == "allowed",
                    // Unreadable scopes allow nothing rather than everything.
                    rules: Rules::parse(&row.get::<_, String>(4)?)
                        .unwrap_or_else(|_| Rules::none()),
                },
            );
        }
        let registry = Arc::new(registry);
        self.data_version.store(version, Ordering::Relaxed);
        *current = Some(registry.clone());
        Ok(registry)
    }

    /// The registrations to check a request against.
    fn registry(&self) -> Result<Arc<Registry>> {
        let now = self.opened.elapsed().as_millis() as u64;
        let last = self.checked.load(Ordering::Relaxed);
        // One request a second looks; the others do not wait for it.
        if now >= last + RECHECK_MS
            && self
                .checked
                .compare_exchange(last, now, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
        {
            let db = self.lock()?;
            let version: i64 = db.pragma_query_value(None, "data_version", |r| r.get(0))?;
            if version != self.data_version.load(Ordering::Relaxed) {
                return self.reload(&db);
            }
        }
        if let Some(registry) = self.loaded()? {
            return Ok(registry);
        }
        let db = self.lock()?;
        // Another request may have read it while this one waited.
        match self.loaded()? {
            Some(registry) => Ok(registry),
            None => self.reload(&db),
        }
    }

    fn loaded(&self) -> Result<Option<Arc<Registry>>> {
        let current = self.registry.read().map_err(|_| "Registry poisoned")?;
        Ok(current.clone())
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| "Auth database poisoned".into())
    }

    /// Whether keys are stored hashed (schema v2).
    pub fn hashed(&self) -> bool {
        self.hashed
    }

    /// Resolve a claimed ID or client address to the registered namespace.
    pub fn authenticate(
        &self,
        ip: &str,
        claim: Option<&str>,
        api_key: &str,
    ) -> Result<Option<String>> {
        Ok(self.lookup(ip, claim, api_key)?.map(|caller| caller.id))
    }

    /// Like [`Self::authenticate`], with the key's scopes (step 13.2), for one
    /// request: it counts against the key's request limit (step 13.4), and
    /// `Caller::throttled` says when it is over.
    pub fn authorize(
        &self,
        ip: &str,
        claim: Option<&str>,
        api_key: &str,
    ) -> Result<Option<Caller>> {
        let Some(mut caller) = self.lookup(ip, claim, api_key)? else {
            return Ok(None);
        };
        if let Some(rate) = caller.rules.rate() {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_millis() as u64);
            let mut limits = self.limits.lock().map_err(|_| "Request limits poisoned")?;
            let step = ssdb_core::rate_limit::gcra_step(
                limits.get(&caller.id).copied(),
                now,
                rate.limit.into(),
                rate.period.into(),
                rate.burst.into(),
                1,
            );
            if step.allowed {
                if limits.len() > 100_000 {
                    // Forget the keys whose limit is full again.
                    limits.retain(|_, tat| *tat > now as f64);
                }
                limits.insert(caller.id.clone(), step.tat);
            } else {
                caller.throttled = Some(step.retry_after.max(1.0) as u64);
            }
        }
        Ok(Some(caller))
    }

    fn lookup(&self, ip: &str, claim: Option<&str>, api_key: &str) -> Result<Option<Caller>> {
        if api_key.is_empty() {
            return Ok(None);
        }
        let registry = self.registry()?;
        let check = |id: &str, found: &Registration| {
            (found.key.matches(api_key) && found.allowed).then(|| Caller {
                id: id.into(),
                rules: found.rules.clone(),
                throttled: None,
            })
        };
        let claim = claim.filter(|s| !s.is_empty() && *s != "Local");
        if let Some(id) = claim {
            if let Some(found) = registry.get(id) {
                return Ok(check(id, found));
            }
        }
        for id in [ip.strip_prefix("::ffff:").unwrap_or(ip), ip] {
            if let Some(found) = registry.get(id).filter(|_| !id.is_empty()) {
                if claim.is_some_and(|claimed| claimed != id) {
                    return Ok(None);
                }
                return Ok(check(id, found));
            }
        }
        Ok(None)
    }
}
impl AuthStore {
    fn select_sql(&self) -> &'static str {
        if self.hashed {
            "SELECT address,api_key,status,registered_at,key_hint,scopes FROM servers"
        } else {
            "SELECT address,api_key,status,registered_at,'','' FROM servers"
        }
    }

    fn server(
        &self,
        db: &Connection,
        address: &str,
    ) -> Result<Option<crate::admin::proto::Server>> {
        Ok(db
            .query_row(
                &format!("{} WHERE address=?1", self.select_sql()),
                [address],
                server_row,
            )
            .optional()?)
    }

    /// Engine-only server registry listing. With hashed keys, `api_key` is
    /// `••••` and the key's last 4 characters.
    pub fn list_servers(&self) -> Result<Vec<crate::admin::proto::Server>> {
        let db = self.lock()?;
        let mut query = db.prepare(&format!("{} ORDER BY address", self.select_sql()))?;
        let rows = query
            .query_map([], server_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }
    /// Register or update one server with a generated key when omitted. The
    /// answer carries the key itself: with hashed keys the only time it is shown.
    pub fn upsert_server(
        &self,
        address: &str,
        key: &str,
        status: &str,
        now: u64,
    ) -> Result<crate::admin::proto::Server> {
        self.upsert_server_with(address, key, status, now, None, false)
    }

    /// [`Self::upsert_server`] with scopes (absent: keep them) and `keep_key`:
    /// change only the status and scopes of an existing server.
    pub fn upsert_server_with(
        &self,
        address: &str,
        key: &str,
        status: &str,
        now: u64,
        scopes: Option<&str>,
        keep_key: bool,
    ) -> Result<crate::admin::proto::Server> {
        let scopes = scopes
            .map(|text| Rules::parse(text).map(|rules| rules.to_json()))
            .transpose()?;
        if scopes.is_some() && !self.hashed {
            return Err("Scopes need configuration schema v2: stop the server and run `ssdiskdb-server migrate-config up`".into());
        }
        if keep_key {
            if !key.is_empty() {
                return Err("keep_key keeps the current key: send no api_key".into());
            }
            if !status.is_empty() && !matches!(status, "allowed" | "blocked") {
                return Err("Server status must be 'allowed' or 'blocked'".into());
            }
            let db = self.lock_to_change()?;
            let changed = db.execute(
                "UPDATE servers SET status=CASE WHEN ?2='' THEN status ELSE ?2 END WHERE address=?1",
                (address, status),
            )?;
            if changed == 0 {
                return Err(format!("Server {address} is not registered").into());
            }
            if let Some(scopes) = &scopes {
                db.execute(
                    "UPDATE servers SET scopes=?1 WHERE address=?2",
                    (scopes, address),
                )?;
            }
            return Ok(self.server(&db, address)?.ok_or("Server vanished")?);
        }
        if address.is_empty()
            || address.eq_ignore_ascii_case("local")
            || (address.parse::<std::net::IpAddr>().is_err()
                && (address.len() > 128
                    || !address
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))))
        {
            return Err("Server address must be an IP address or a non-reserved ID of letters, digits, '.', '_' or '-'".into());
        }
        let status = if status.is_empty() { "allowed" } else { status };
        if !matches!(status, "allowed" | "blocked") {
            return Err("Server status must be 'allowed' or 'blocked'".into());
        }
        let key = if key.is_empty() {
            random_api_key()?
        } else {
            key.into()
        };
        let db = self.lock_to_change()?;
        if self.hashed {
            db.execute("INSERT INTO servers(address,api_key,status,registered_at,key_hash,key_hint,scopes) VALUES(?1,'',?2,?3,?4,?5,COALESCE(?6,'')) ON CONFLICT(address) DO UPDATE SET api_key='',status=excluded.status,key_hash=excluded.key_hash,key_hint=excluded.key_hint,scopes=COALESCE(?6,scopes)",
                (address, status, now as i64, hash_key(&key)?, hint(&key), &scopes))?;
        } else {
            db.execute("INSERT INTO servers VALUES(?1,?2,?3,?4) ON CONFLICT(address) DO UPDATE SET api_key=excluded.api_key,status=excluded.status",(address,&key,status,now as i64))?;
        }
        let mut server = self.server(&db, address)?.ok_or("Server vanished")?;
        server.api_key = key;
        Ok(server)
    }
    /// Delete an identity registration.
    pub fn remove_server(&self, address: &str) -> Result<bool> {
        let removed = self
            .lock_to_change()?
            .execute("DELETE FROM servers WHERE address=?1", [address])?;
        Ok(removed == 1)
    }
    /// Toggle the server's access state or replace its API key. A new key is
    /// in the answer (shown once with hashed keys).
    pub fn change_server(
        &self,
        address: &str,
        reissue: bool,
    ) -> Result<Option<crate::admin::proto::Server>> {
        let db = self.lock_to_change()?;
        let mut fresh = None;
        if reissue {
            let key = random_api_key()?;
            if self.hashed {
                db.execute(
                    "UPDATE servers SET api_key='',key_hash=?1,key_hint=?2 WHERE address=?3",
                    (hash_key(&key)?, hint(&key), address),
                )?;
            } else {
                db.execute(
                    "UPDATE servers SET api_key=?1 WHERE address=?2",
                    (&key, address),
                )?;
            }
            fresh = Some(key);
        } else {
            db.execute("UPDATE servers SET status=CASE status WHEN 'allowed' THEN 'blocked' ELSE 'allowed' END WHERE address=?1",[address])?;
        }
        let server = self.server(&db, address)?;
        Ok(server.map(|mut s| {
            if let Some(key) = fresh {
                s.api_key = key;
            }
            s
        }))
    }
}
fn server_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<crate::admin::proto::Server> {
    let key: String = r.get(1)?;
    let key_hint: String = r.get(4)?;
    Ok(crate::admin::proto::Server {
        address: r.get(0)?,
        // A hashed key cannot be shown: its last characters say which one it is.
        api_key: if key.is_empty() {
            format!("{MASK}{key_hint}")
        } else {
            key
        },
        status: r.get(2)?,
        registered_at_ms: r.get(3)?,
        scopes_json: r.get(5)?,
    })
}
fn random_api_key() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes)?;
    Ok(format!("ssdb_{}", hex(&bytes)))
}

/// What `migrate-config` did.
#[derive(Debug, Default)]
pub struct Migration {
    /// The schema before.
    pub from: i64,
    /// The schema after.
    pub to: i64,
    /// The copy of the file taken first, if anything changed.
    pub backup: Option<std::path::PathBuf>,
    /// Going down: the new key of each server whose key was stored hashed.
    pub new_keys: Vec<(String, String)>,
    /// Whether the object storage secret was encrypted (up) or decrypted (down).
    pub secrets_changed: bool,
}

/// Moves the configuration file of `folder` to schema v2 (`up`: keys hashed,
/// plaintext removed) or back to v1 (`down`: every hashed key is replaced by
/// a new plaintext key, since a hash cannot be turned back). Refuses while a
/// server runs on the folder. Takes a copy of the file first.
pub fn migrate(folder: &Path, up: bool) -> Result<Migration> {
    migrate_with(folder, up, None)
}

/// [`migrate`] with the secrets key file (default `<folder>/ssdiskdb-secrets.key`):
/// `up` encrypts the stored object storage secret with it (creating it when
/// missing), `down` decrypts it.
pub fn migrate_with(folder: &Path, up: bool, key_file: Option<&Path>) -> Result<Migration> {
    let key_file = key_file.map_or_else(
        || folder.join(ssdb_core::secrets::KEY_FILE),
        Path::to_path_buf,
    );
    let path = folder.join(FILE);
    if !path.exists() {
        return Err(format!("{} not found", path.display()).into());
    }
    let mut db = Connection::open(&path)?;
    db.busy_timeout(Duration::from_secs(5))?;
    let from: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if !(1..=SCHEMA).contains(&from) {
        return Err(
            format!("Unsupported configuration database version {from}; expected 1 or 2").into(),
        );
    }
    let to = if up { 2 } else { 1 };
    if from == to {
        return Ok(Migration {
            from,
            to,
            ..Default::default()
        });
    }
    if server_running(&db) {
        return Err("A server is running on this folder: stop it first".into());
    }
    let backup = backup_path(&path, if up { "pre-v2" } else { "pre-v1" });
    db.execute("VACUUM INTO ?1", [backup.to_string_lossy()])?;
    let tx = db.transaction()?;
    let mut new_keys = Vec::new();
    let mut secrets_changed = false;
    if up {
        tx.execute_batch(
            "ALTER TABLE servers ADD COLUMN key_hash TEXT NOT NULL DEFAULT '';
             ALTER TABLE servers ADD COLUMN key_hint TEXT NOT NULL DEFAULT '';",
        )?;
        add_scopes_column(&tx)?;
        hash_plaintext_rows(&tx)?;
        let key =
            ssdb_core::secrets::SecretBox::load_or_create(&key_file).map_err(|e| e.message())?;
        secrets_changed =
            ssdb_core::backup_manager::seal_stored(&tx, &key).map_err(|e| e.message())?;
    } else {
        if has_sealed_secrets(&tx)? {
            let key = ssdb_core::secrets::SecretBox::load(&key_file).map_err(|e| e.message())?;
            secrets_changed =
                ssdb_core::backup_manager::open_stored(&tx, &key).map_err(|e| e.message())?;
        }
        let hashed: Vec<String> = tx
            .prepare("SELECT address FROM servers WHERE api_key='' ORDER BY address")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for address in hashed {
            let key = random_api_key()?;
            tx.execute(
                "UPDATE servers SET api_key=?1 WHERE address=?2",
                (&key, &address),
            )?;
            new_keys.push((address, key));
        }
        tx.execute_batch(
            "ALTER TABLE servers DROP COLUMN key_hash; ALTER TABLE servers DROP COLUMN key_hint;",
        )?;
        if has_column(&tx, "scopes")? {
            // Scopes cannot be kept in v1: every key gets full access again.
            tx.execute_batch("ALTER TABLE servers DROP COLUMN scopes;")?;
        }
    }
    tx.pragma_update(None, "user_version", to)?;
    tx.commit()?;
    Ok(Migration {
        from,
        to,
        backup: Some(backup),
        new_keys,
        secrets_changed,
    })
}

/// Whether the backup settings hold an encrypted object storage secret.
fn has_sealed_secrets(db: &Connection) -> Result<bool> {
    let text: Option<String> = db
        .query_row(
            "SELECT value FROM meta WHERE key='backup-manager:settings'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(text
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .is_some_and(|v| ssdb_core::secrets::has_sealed(&v["storage"])))
}

/// Whether the control endpoint a running server records answers.
fn server_running(db: &Connection) -> bool {
    let endpoint: Option<(String, u16)> = db
        .query_row(
            "SELECT host,port FROM control_endpoint WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten();
    endpoint.is_some_and(|(host, port)| {
        format!("{host}:{port}")
            .parse::<std::net::SocketAddr>()
            .is_ok_and(|address| {
                std::net::TcpStream::connect_timeout(&address, Duration::from_millis(500)).is_ok()
            })
    })
}

/// `<file>.<label>.bak`, or with a number when that exists.
fn backup_path(path: &Path, label: &str) -> std::path::PathBuf {
    let first = path.with_extension(format!("sqlite.{label}.bak"));
    (1..)
        .map(|n| {
            if n == 1 {
                first.clone()
            } else {
                path.with_extension(format!("sqlite.{label}.{n}.bak"))
            }
        })
        .find(|candidate| !candidate.exists())
        .unwrap_or(first)
}

impl AuthStore {
    pub(crate) fn set_control_endpoint(&self, port: u16, token: &str, now: u64) -> Result<()> {
        self.lock()?.execute(
            "INSERT INTO control_endpoint (id,pid,host,port,token,started_at) VALUES(1,?1,'127.0.0.1',?2,?3,?4) ON CONFLICT(id) DO UPDATE SET pid=excluded.pid,host=excluded.host,port=excluded.port,token=excluded.token,started_at=excluded.started_at",
            (std::process::id(),port,token,now as i64))?;
        Ok(())
    }
    pub(crate) fn clear_control_endpoint(&self, token: &str) -> Result<()> {
        self.lock()?.execute(
            "DELETE FROM control_endpoint WHERE id=1 AND token=?1",
            [token],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn corpus_auth() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../conformance/corpus/sqlite/v0.5-config.sqlite"
            ),
            dir.path().join(FILE),
        )
        .unwrap();
        let store = AuthStore::open(dir.path()).unwrap();
        let key = "ssdb_corpus_app_a_0000000000000001";
        assert_eq!(
            store
                .authenticate("127.0.0.1", Some("app-a"), key)
                .unwrap()
                .as_deref(),
            Some("app-a")
        );
        assert_eq!(
            store.authenticate("::1", Some("app-a"), "wrong").unwrap(),
            None
        );
        assert_eq!(
            store
                .authenticate("10.0.0.5", None, "ssdb_corpus_blocked_00000000000003")
                .unwrap(),
            None
        );
        let ipv6 = "ssdb_corpus_ipv6_000000000000000002";
        assert_eq!(
            store
                .authenticate("::1", Some("Local"), ipv6)
                .unwrap()
                .as_deref(),
            Some("::1")
        );
        assert_eq!(
            store.authenticate("::1", Some("unknown"), ipv6).unwrap(),
            None
        );
        let db = store.db.lock().unwrap();
        assert_eq!(
            db.pragma_query_value(None, "journal_mode", |r| r.get::<_, String>(0))
                .unwrap(),
            "wal"
        );
        assert_eq!(
            db.pragma_query_value(None, "busy_timeout", |r| r.get::<_, i64>(0))
                .unwrap(),
            5000
        );
        db.pragma_update(None, "user_version", 3).unwrap();
        drop(db);
        drop(store);
        assert!(AuthStore::open(dir.path()).is_err());
    }

    fn corpus_copy() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::copy(
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../conformance/corpus/sqlite/v0.5-config.sqlite"
            ),
            dir.path().join(FILE),
        )
        .unwrap();
        dir
    }

    fn version(dir: &Path) -> i64 {
        Connection::open(dir.join(FILE))
            .unwrap()
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn new_folders_store_only_hashes() {
        let dir = tempfile::tempdir().unwrap();
        let store = AuthStore::open(dir.path()).unwrap();
        assert!(store.hashed());
        let created = store.upsert_server("app", "", "allowed", 1).unwrap();
        assert!(
            created.api_key.starts_with("ssdb_"),
            "the new key is shown once"
        );
        assert_eq!(
            store
                .authenticate("::1", Some("app"), &created.api_key)
                .unwrap()
                .as_deref(),
            Some("app")
        );
        assert_eq!(
            store
                .authenticate("::1", Some("app"), "ssdb_wrong")
                .unwrap(),
            None
        );
        let listed = &store.list_servers().unwrap()[0];
        assert_eq!(
            listed.api_key,
            format!("••••{}", &created.api_key[created.api_key.len() - 4..])
        );
        let raw: (String, String) = store
            .db
            .lock()
            .unwrap()
            .query_row("SELECT api_key,key_hash FROM servers", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(raw.0, "", "no plaintext on disk");
        assert!(raw.1.starts_with("sha256$") && !raw.1.contains(&created.api_key));
        let renewed = store.change_server("app", true).unwrap().unwrap();
        assert_ne!(renewed.api_key, created.api_key);
        assert_eq!(
            store
                .authenticate("::1", Some("app"), &created.api_key)
                .unwrap(),
            None
        );
        assert!(
            store
                .authenticate("::1", Some("app"), &renewed.api_key)
                .unwrap()
                .is_some()
        );
        // A row an older tool writes in plaintext still works, and is hashed at the next start.
        // The other program's change is seen without going through this store.
        let outside = Connection::open(dir.path().join(FILE)).unwrap();
        outside.execute("INSERT INTO servers(address,api_key,status,registered_at) VALUES('old','old-key-1','allowed',1)", []).unwrap();
        std::thread::sleep(Duration::from_millis(RECHECK_MS + 100));
        assert!(
            store
                .authenticate("::1", Some("old"), "old-key-1")
                .unwrap()
                .is_some()
        );
        outside
            .execute(
                "UPDATE servers SET status='blocked' WHERE address='old'",
                [],
            )
            .unwrap();
        std::thread::sleep(Duration::from_millis(RECHECK_MS + 100));
        assert_eq!(
            store.authenticate("::1", Some("old"), "old-key-1").unwrap(),
            None
        );
        outside
            .execute(
                "UPDATE servers SET status='allowed' WHERE address='old'",
                [],
            )
            .unwrap();
        drop((store, outside));
        let store = AuthStore::open(dir.path()).unwrap();
        assert_eq!(store.list_servers().unwrap()[1].api_key, "••••ey-1");
        assert!(
            store
                .authenticate("::1", Some("old"), "old-key-1")
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn migrate_up_then_down() {
        let dir = corpus_copy();
        let key = "ssdb_corpus_app_a_0000000000000001";
        let up = migrate(dir.path(), true).unwrap();
        assert_eq!((up.from, up.to, version(dir.path())), (1, 2, 2));
        assert!(up.backup.as_ref().is_some_and(|b| b.exists()));
        assert_eq!(
            migrate(dir.path(), true).unwrap().backup,
            None,
            "already v2: nothing to do"
        );
        let store = AuthStore::open(dir.path()).unwrap();
        assert!(store.hashed());
        assert_eq!(
            store
                .authenticate("::1", Some("app-a"), key)
                .unwrap()
                .as_deref(),
            Some("app-a")
        );
        assert!(
            store
                .list_servers()
                .unwrap()
                .iter()
                .all(|s| s.api_key.starts_with("••••"))
        );
        drop(store);

        let down = migrate(dir.path(), false).unwrap();
        assert_eq!((down.from, down.to, version(dir.path())), (2, 1, 1));
        let (address, fresh) = down
            .new_keys
            .iter()
            .find(|(a, _)| a == "app-a")
            .unwrap()
            .clone();
        let store = AuthStore::open(dir.path()).unwrap();
        assert!(!store.hashed());
        assert_eq!(
            store.authenticate("::1", Some(&address), key).unwrap(),
            None,
            "the old key is gone"
        );
        assert!(
            store
                .authenticate("::1", Some(&address), &fresh)
                .unwrap()
                .is_some()
        );
        // 0.5 inserts four values: the v1 shape is back.
        store
            .db
            .lock()
            .unwrap()
            .execute(
                "INSERT INTO servers VALUES('x','x-key-123','allowed',1)",
                [],
            )
            .unwrap();
    }

    #[test]
    fn scopes_are_stored_and_returned() {
        let dir = tempfile::tempdir().unwrap();
        let store = AuthStore::open(dir.path()).unwrap();
        let created = store
            .upsert_server_with(
                "app",
                "",
                "allowed",
                1,
                Some(r#"{"permissions":["read"],"keys":["cache:*"]}"#),
                false,
            )
            .unwrap();
        assert_eq!(
            created.scopes_json,
            r#"{"keys":["cache:*"],"permissions":["read"]}"#
        );
        let caller = store
            .authorize("::1", Some("app"), &created.api_key)
            .unwrap()
            .unwrap();
        assert!(caller.rules.check_key("cache:a").is_ok() && caller.rules.check_key("x").is_err());
        // keep_key: scopes change, the key stays.
        let changed = store
            .upsert_server_with("app", "", "", 2, Some(""), true)
            .unwrap();
        assert_eq!(
            (changed.scopes_json.as_str(), changed.status.as_str()),
            ("", "allowed")
        );
        assert!(
            store
                .authorize("::1", Some("app"), &created.api_key)
                .unwrap()
                .unwrap()
                .rules
                .is_full()
        );
        // A new key (upsert without scopes) keeps the scopes.
        store
            .upsert_server_with("app", "", "", 3, Some(r#"{"permissions":["write"]}"#), true)
            .unwrap();
        let renewed = store.upsert_server("app", "", "allowed", 4).unwrap();
        assert_eq!(renewed.scopes_json, r#"{"permissions":["write"]}"#);
        assert!(
            store
                .upsert_server_with("nobody", "", "", 5, Some(""), true)
                .is_err()
        );
        assert!(
            store
                .upsert_server_with("app", "k-12345678", "", 5, None, true)
                .is_err()
        );
        assert!(
            store
                .upsert_server_with("app", "", "", 5, Some(r#"{"permissions":["root"]}"#), true)
                .is_err()
        );
        drop(store);

        // Schema v1 has no scopes.
        let v1 = corpus_copy();
        let store = AuthStore::open(v1.path()).unwrap();
        assert!(
            store
                .upsert_server_with("app-a", "", "", 1, Some(""), true)
                .is_err()
        );
        drop(store);
        migrate(v1.path(), true).unwrap();
        let store = AuthStore::open(v1.path()).unwrap();
        store
            .upsert_server_with(
                "app-a",
                "",
                "",
                1,
                Some(r#"{"permissions":["read"]}"#),
                true,
            )
            .unwrap();
        drop(store);
        migrate(v1.path(), false).unwrap();
        let has_scopes = Connection::open(v1.path().join(FILE))
            .unwrap()
            .prepare("SELECT scopes FROM servers")
            .is_ok();
        assert!(!has_scopes, "down drops the scopes column");
    }

    #[test]
    fn migrate_seals_and_opens_the_storage_secret() {
        let dir = corpus_copy();
        let stored =
            r#"{"storage":{"region":"auto","accessKeyId":"AKIA","secretAccessKey":"s3-secret"}}"#;
        let settings = |dir: &Path| -> String {
            Connection::open(dir.join(FILE))
                .unwrap()
                .query_row(
                    "SELECT value FROM meta WHERE key='backup-manager:settings'",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
        };
        Connection::open(dir.path().join(FILE))
            .unwrap()
            .execute(
                "INSERT OR REPLACE INTO meta VALUES('backup-manager:settings',?1)",
                [stored],
            )
            .unwrap();
        let key_file = dir.path().join("elsewhere.key");
        let up = migrate_with(dir.path(), true, Some(&key_file)).unwrap();
        assert!(up.secrets_changed && key_file.exists());
        assert!(!settings(dir.path()).contains("s3-secret"));
        // Down needs the same key file.
        assert!(migrate_with(dir.path(), false, Some(&dir.path().join("missing.key"))).is_err());
        let down = migrate_with(dir.path(), false, Some(&key_file)).unwrap();
        assert!(down.secrets_changed && settings(dir.path()).contains("s3-secret"));
    }

    #[test]
    fn request_limits_count_each_authorized_request() {
        let dir = tempfile::tempdir().unwrap();
        let store = AuthStore::open(dir.path()).unwrap();
        let key = store
            .upsert_server_with(
                "app",
                "",
                "allowed",
                1,
                Some(r#"{"rate":{"limit":2,"period":60000}}"#),
                false,
            )
            .unwrap()
            .api_key;
        let throttled = |store: &AuthStore| {
            store
                .authorize("::1", Some("app"), &key)
                .unwrap()
                .unwrap()
                .throttled
        };
        assert_eq!(throttled(&store), None);
        // The handshake (authenticate) does not count.
        store
            .authenticate("::1", Some("app"), &key)
            .unwrap()
            .unwrap();
        assert_eq!(throttled(&store), None);
        let retry = throttled(&store).expect("the third request is over the limit");
        assert!((1..=30_000).contains(&retry), "{retry}");
        assert!(
            store
                .authorize("::1", Some("app"), &key)
                .unwrap()
                .unwrap()
                .check_rate()
                .is_err()
        );
        // Removing the limit applies at once.
        store
            .upsert_server_with("app", "", "", 2, Some(""), true)
            .unwrap();
        assert_eq!(throttled(&store), None);
    }
}
