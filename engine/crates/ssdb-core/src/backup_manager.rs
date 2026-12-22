//! Scheduled backups. All metadata lives in the existing engine SQLite meta table.
use crate::{
    backup::Secret,
    core::{Core, CoreError, Result},
    stats::error,
};
use rusqlite::{Connection, OptionalExtension};
use serde_json::{Value as Json, json};
use ssdb_storage::Storage;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{Notify, watch};

const SETTINGS: &str = "backup-manager:settings";
const LAST: &str = "backup-manager:last-run";
/// Schedule persisted in the Node settings shape.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Schedule {
    /// Enable automatic backups.
    pub enabled: bool,
    /// Interval in minutes, from five minutes to one year.
    pub interval_minutes: u64,
    /// Number of scheduled files retained per location.
    pub keep: usize,
    /// Copy to connected object storage.
    pub upload: bool,
}
impl Default for Schedule {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_minutes: 1440,
            keep: 7,
            upload: false,
        }
    }
}
impl Schedule {
    fn validate(&self) -> Result<()> {
        if !(5..=525600).contains(&self.interval_minutes) {
            return Err(CoreError::Range(
                "The interval in minutes must be a whole number from 5 to 525600".into(),
            ));
        }
        if !(1..=1000).contains(&self.keep) {
            return Err(CoreError::Range(
                "The number of backups to keep must be a whole number from 1 to 1000".into(),
            ));
        }
        Ok(())
    }
}
fn get(db: &Connection, key: &str) -> Result<Option<String>> {
    db.query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
        .optional()
        .map_err(error)
}
fn put(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.execute("INSERT INTO meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[key,value]).map_err(error)?;
    Ok(())
}
fn settings(db: &Connection) -> Result<Json> {
    get(db, SETTINGS)?.map_or(Ok(json!({})), |s| serde_json::from_str(&s).map_err(error))
}
fn config(db: &Connection) -> Result<(Schedule, Option<u64>, Json)> {
    let data = settings(db)?;
    let s = &data["schedule"];
    let schedule = Schedule {
        enabled: s["enabled"] == true,
        interval_minutes: s["intervalMinutes"].as_u64().unwrap_or(1440),
        keep: s["keep"].as_u64().unwrap_or(7) as usize,
        upload: s["upload"] == true,
    };
    schedule.validate()?;
    let last = get(db, LAST)?
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|n| *n > 0 && *n <= 9007199254740991);
    Ok((schedule, last, data["storage"].clone()))
}
fn prune(mut names: Vec<String>, keep: usize) -> Vec<String> {
    names.retain(|s| {
        s.starts_with("auto-")
            && s.ends_with(".ssdbak")
            && s.len() <= 188
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    });
    names.sort_unstable_by(|a, b| b.cmp(a));
    names.into_iter().skip(keep).collect()
}
/// One manager per engine. The caller supplies the engine configuration connection.
pub struct Manager<S: Storage> {
    core: Arc<Core<S>>,
    db: Mutex<Connection>,
    dir: PathBuf,
    fixed: bool,
    busy: tokio::sync::Mutex<()>,
    changed: Notify,
    last_error: Mutex<Option<String>>,
}
impl<S: Storage> Manager<S> {
    /// Attach to the engine meta table, preserving all unrelated settings.
    pub fn new(core: Arc<Core<S>>, db: Connection, dir: PathBuf, fixed: bool) -> Result<Self> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
        )
        .map_err(error)?;
        config(&db)?;
        Ok(Self {
            core,
            db: Mutex::new(db),
            dir,
            fixed,
            busy: Default::default(),
            changed: Notify::new(),
            last_error: Default::default(),
        })
    }
    /// Prevent managed file operations from overlapping automatic backups.
    pub async fn exclusive(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.busy.lock().await
    }
    /// Connected storage configuration, only for the trusted management service.
    pub fn storage_settings(&self) -> Result<Json> {
        Ok(config(&self.db.lock().unwrap())?.2)
    }
    /// Return the schedule and last attempt time in epoch milliseconds.
    pub fn status(&self) -> Result<(Schedule, Option<u64>)> {
        let (s, t, _) = config(&self.db.lock().unwrap())?;
        Ok((s, t))
    }
    /// Most recent failure, cleared on success.
    pub fn last_error(&self) -> Option<String> {
        self.last_error.lock().unwrap().clone()
    }
    /// Persist a destination only after a temporary probe can be written, listed and removed.
    pub async fn connect_storage(&self, mut storage: Json) -> Result<()> {
        let _busy = self.busy.lock().await;
        if !storage.is_object() {
            return Err(error("Expected object storage settings"));
        }
        let previous = settings(&self.db.lock().unwrap())?;
        let old = &previous["storage"];
        // AWS S3 needs only a region: store the endpoint it implies, so status shows it.
        let region = storage["region"].as_str().map(str::trim).unwrap_or("");
        if storage["endpoint"]
            .as_str()
            .is_none_or(|e| e.trim().is_empty())
            && !region.is_empty()
            && region != "auto"
        {
            storage["endpoint"] = Json::String(format!("https://s3.{region}.amazonaws.com"));
        }
        if storage["secretAccessKey"].as_str().unwrap_or("").is_empty()
            && storage["accessKeyId"] == old["accessKeyId"]
            && storage["endpoint"]
                .as_str()
                .map(|s| s.trim_end_matches('/'))
                == old["endpoint"].as_str().map(|s| s.trim_end_matches('/'))
        {
            storage["secretAccessKey"] = old["secretAccessKey"].clone();
            if storage["sessionToken"].as_str().unwrap_or("").is_empty()
                && !old["sessionToken"].is_null()
            {
                storage["sessionToken"] = old["sessionToken"].clone();
            }
        }
        let checked = tokio::task::spawn_blocking(move || -> Result<Json> {
            let client = crate::object_storage::ObjectStorage::new(&storage)?;
            let probe = tempfile::NamedTempFile::new().map_err(error)?;
            std::fs::write(probe.path(), b"SSDiskDB connection test. Safe to delete.\n")
                .map_err(error)?;
            let name = format!("ssdb-probe-{:016x}", getrandom::u64().map_err(error)?);
            client.upload(probe.path(), &name)?;
            let listing = client.list();
            client.remove(&name)?;
            if !listing?.iter().any(|o| o.name == name) {
                return Err(error("Object store did not list the probe"));
            }
            Ok(storage)
        })
        .await
        .map_err(error)??;
        let db = self.db.lock().unwrap();
        let mut data = settings(&db)?;
        let object = data
            .as_object_mut()
            .ok_or_else(|| error("Invalid backup settings"))?;
        object.insert("storage".into(), checked);
        put(&db, SETTINGS, &data.to_string())
    }
    /// Remove credentials without deleting remote backups.
    pub async fn disconnect_storage(&self) -> Result<()> {
        let _busy = self.busy.lock().await;
        let db = self.db.lock().unwrap();
        let (schedule, _, _) = config(&db)?;
        let data = json!({"schedule":{
            "enabled":schedule.enabled,"intervalMinutes":schedule.interval_minutes,
            "keep":schedule.keep,"upload":false
        }});
        put(&db, SETTINGS, &data.to_string())
    }
    /// Persist a schedule and wake the worker.
    pub fn set_schedule(&self, s: Schedule) -> Result<()> {
        if self.fixed {
            return Err(CoreError::Type("This server was started with its own backup schedule (--backup-dir and --backup-interval). Start it without them to schedule backups here.".into()));
        }
        s.validate()?;
        let db = self.db.lock().unwrap();
        let mut data = settings(&db)?;
        if !data.is_object() {
            return Err(error("Invalid backup settings"));
        }
        if s.upload && data["storage"].is_null() {
            return Err(CoreError::Type(
                "Connect object storage before uploading scheduled backups".into(),
            ));
        }
        data["schedule"] = json!({"enabled":s.enabled,"intervalMinutes":s.interval_minutes,"keep":s.keep,"upload":s.upload});
        put(&db, SETTINGS, &data.to_string())?;
        self.changed.notify_one();
        Ok(())
    }
    /// Perform one due backup. Persist the attempt before I/O to avoid immediate retries.
    pub async fn run_due(&self) -> Result<bool> {
        let Ok(_busy) = self.busy.try_lock() else {
            return Ok(false);
        };
        let now = self.core.now();
        let (s, storage) = {
            let db = self.db.lock().unwrap();
            let (s, last, storage) = config(&db)?;
            if self.fixed
                || !s.enabled
                || last.is_some_and(|t| now < t + s.interval_minutes * 60000)
            {
                return Ok(false);
            }
            put(&db, LAST, &now.to_string())?;
            (s, storage)
        };
        let outcome = self.create(now, s, storage).await;
        *self.last_error.lock().unwrap() = outcome.as_ref().err().map(|e| e.to_string());
        outcome.map(|()| true)
    }
    async fn create(&self, now: u64, s: Schedule, storage: Json) -> Result<()> {
        let stamp = time::OffsetDateTime::from_unix_timestamp_nanos(now as i128 * 1000000)
            .map_err(error)?
            .format(time::macros::format_description!(
                "[year][month][day]T[hour][minute][second][subsecond digits:3]Z"
            ))
            .map_err(error)?;
        let name = format!("auto-{stamp}.ssdbak");
        let key = std::env::var("SSDISKDB_BACKUP_PASSPHRASE")
            .ok()
            .filter(|s| !s.is_empty())
            .map(|s| Secret::Passphrase(zeroize::Zeroizing::new(s)));
        self.core
            .backup_with_key(&self.dir.join(&name), true, key)
            .await?;
        let names = std::fs::read_dir(&self.dir)
            .map_err(error)?
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .collect();
        for old in prune(names, s.keep) {
            std::fs::remove_file(self.dir.join(old)).map_err(error)?;
        }
        if s.upload && !storage.is_null() {
            let path = self.dir.join(&name);
            tokio::task::spawn_blocking(move || -> Result<()> {
                let client = crate::object_storage::ObjectStorage::new(&storage)?;
                client.upload(&path, &name)?;
                let names = client.list()?.into_iter().map(|item| item.name).collect();
                for old in prune(names, s.keep) {
                    client.remove(&old)?;
                }
                Ok(())
            })
            .await
            .map_err(error)??;
        }
        Ok(())
    }
    /// Run until shutdown, rechecking wall time at least hourly. Finish active writes on stop.
    pub async fn run(&self, mut stop: watch::Receiver<bool>) -> Result<()> {
        while !*stop.borrow() {
            let (s, last) = self.status()?;
            let wait = if s.enabled && !self.fixed {
                last.map_or(1000, |t| {
                    (t + s.interval_minutes * 60000)
                        .saturating_sub(self.core.now())
                        .clamp(1000, 3600000)
                })
            } else {
                3600000
            };
            tokio::select! {
            r=stop.changed()=>if r.is_err(){break;},
            _=self.changed.notified()=>{},
            _=tokio::time::sleep(Duration::from_millis(wait))=>{let _=self.run_due().await;}
            }
        }
        Ok(())
    }
}
#[tokio::test]
async fn backup_manager_schedule() {
    use std::sync::atomic::{AtomicU64, Ordering};
    let clock = Arc::new(AtomicU64::new(1700000000000));
    let c = clock.clone();
    let core = Arc::new(
        Core::open(
            ssdb_storage::MemStorage::new(),
            crate::core::CoreOptions {
                clock: Arc::new(move || c.load(Ordering::Relaxed)),
                ..Default::default()
            },
        )
        .await
        .unwrap(),
    );
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("meta.sqlite");
    let open = || {
        Manager::new(
            core.clone(),
            Connection::open(&file).unwrap(),
            dir.path().into(),
            false,
        )
        .unwrap()
    };
    let m = open();
    assert_eq!(m.status().unwrap(), (Schedule::default(), None));
    let s = Schedule {
        enabled: true,
        interval_minutes: 5,
        keep: 1,
        upload: false,
    };
    assert!(m.set_schedule(Schedule { keep: 0, ..s }).is_err());
    assert!(m.set_schedule(Schedule { upload: true, ..s }).is_err());
    put(
        &m.db.lock().unwrap(),
        SETTINGS,
        r#"{"storage":{"region":"auto"}}"#,
    )
    .unwrap();
    m.set_schedule(s).unwrap();
    assert_eq!(
        settings(&m.db.lock().unwrap()).unwrap()["storage"]["region"],
        "auto"
    );
    let manual = dir.path().join("before-restore-test.ssdbak");
    std::fs::write(&manual, b"keep").unwrap();
    assert!(m.run_due().await.unwrap());
    drop(m);
    let m = open();
    assert_eq!(m.status().unwrap(), (s, Some(1700000000000)));
    assert!(!m.run_due().await.unwrap());
    clock.fetch_add(300000, Ordering::Relaxed);
    assert!(m.run_due().await.unwrap());
    assert!(manual.exists());
    assert_eq!(
        std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("auto-"))
            .count(),
        1
    );
}
