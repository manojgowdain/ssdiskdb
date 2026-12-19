//! API key authentication against the engine-owned SQLite schema v1.
use rusqlite::{Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Mutex, time::Duration};
use subtle::ConstantTimeEq;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const FILE: &str = "ssdiskdb-config.sqlite";
/// Engine configuration database.
pub struct AuthStore(Mutex<Connection>);
impl AuthStore {
    /// Open a schema-v1 database, creating schema v1 only for a new file.
    pub fn open(folder: &Path) -> Result<Self> {
        let path = folder.join(FILE);
        let fresh = !path.exists();
        let db = Connection::open(&path)?;
        let version: i64 = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if !fresh && version != 1 {
            return Err(format!(
                "Unsupported configuration database version {version}; expected 1"
            )
            .into());
        }
        db.busy_timeout(Duration::from_secs(5))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", true)?;
        if fresh {
            db.execute_batch("BEGIN;
                CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
                CREATE TABLE servers(address TEXT PRIMARY KEY,api_key TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('allowed','blocked')),registered_at INTEGER NOT NULL);
                CREATE TABLE admin_account(id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL,password_hash TEXT NOT NULL,updated_at INTEGER NOT NULL);
                CREATE TABLE subaccounts(username TEXT PRIMARY KEY,password_hash TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('junior','senior')),created_at INTEGER NOT NULL);
                CREATE TABLE sessions(token_hash TEXT PRIMARY KEY,username TEXT NOT NULL,role TEXT NOT NULL,expires_at INTEGER NOT NULL);
                CREATE INDEX sessions_expires_at ON sessions(expires_at);
                CREATE TABLE control_endpoint(id INTEGER PRIMARY KEY CHECK(id=1),pid INTEGER NOT NULL,host TEXT NOT NULL,port INTEGER NOT NULL,token TEXT NOT NULL,started_at INTEGER NOT NULL);
                INSERT INTO meta VALUES ('legacy_leveldb_config_imported','1'),('namespace_prefix_v2','1'),('field_keys_v2','1');
                PRAGMA user_version=1; COMMIT;")?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            }
        }
        Ok(Self(Mutex::new(db)))
    }
    /// Resolve a claimed ID or client address to the registered namespace.
    pub fn authenticate(
        &self,
        ip: &str,
        claim: Option<&str>,
        api_key: &str,
    ) -> Result<Option<String>> {
        if api_key.is_empty() {
            return Ok(None);
        }
        let db = self.0.lock().map_err(|_| "Auth database poisoned")?;
        let lookup = |id: &str| {
            db.query_row(
                "SELECT address,api_key,status FROM servers WHERE address=?1",
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
        };
        let check = |r: (String, String, String)| {
            let matched = Sha256::digest(r.1.as_bytes()).ct_eq(&Sha256::digest(api_key.as_bytes()));
            (r.2 == "allowed" && bool::from(matched)).then_some(r.0)
        };
        let claim = claim.filter(|s| !s.is_empty() && *s != "Local");
        if let Some(id) = claim {
            if let Some(record) = lookup(id)? {
                return Ok(check(record));
            }
        }
        for id in [ip.strip_prefix("::ffff:").unwrap_or(ip), ip] {
            if id.is_empty() {
                continue;
            }
            if let Some(record) = lookup(id)? {
                if claim.is_some_and(|claimed| claimed != record.0) {
                    return Ok(None);
                }
                return Ok(check(record));
            }
        }
        Ok(None)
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
        let db = store.0.lock().unwrap();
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
        db.pragma_update(None, "user_version", 2).unwrap();
        drop(db);
        drop(store);
        assert!(AuthStore::open(dir.path()).is_err());
    }
}
