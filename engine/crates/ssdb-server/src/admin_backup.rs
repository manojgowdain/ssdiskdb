//! Backup file operations for the authenticated management listener.
// Preserve tonic's Status at the RPC boundary without extra heap allocation.
#![allow(clippy::result_large_err)]
use serde_json::{Value as Json, json};
use ssdb_core::{
    backup::{Secret, inspect_backup, verify_backup},
    backup_manager::{Manager, Schedule},
    core::Core,
    object_storage::ObjectStorage,
    restore::Mode,
};
use ssdb_storage::LevelStorage;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tonic::Status;

type Result<T> = std::result::Result<T, Status>;
fn internal(e: impl std::fmt::Display) -> Status {
    Status::internal(e.to_string())
}
fn bad(e: impl Into<String>) -> Status {
    Status::invalid_argument(e.into())
}
fn stamp() -> Result<String> {
    time::OffsetDateTime::now_utc()
        .format(time::macros::format_description!(
            "[year][month][day]T[hour][minute][second][subsecond digits:3]Z"
        ))
        .map_err(internal)
}
fn secret(options: &Json) -> Option<Secret> {
    options["passphrase"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| Secret::Passphrase(zeroize::Zeroizing::new(s.into())))
}
fn mode(options: &Json, default: Mode) -> Result<Mode> {
    match options["mode"].as_str() {
        None => Ok(default),
        Some("replace") => Ok(Mode::Replace),
        Some("merge") => Ok(Mode::Merge),
        _ => Err(bad("Restore mode must be 'replace' or 'merge'")),
    }
}
/// Managed backup context sharing the scheduler.
#[derive(Clone)]
pub struct Backups {
    core: Arc<Core<LevelStorage>>,
    pub(crate) manager: Arc<Manager<LevelStorage>>,
    dir: PathBuf,
}
impl Backups {
    /// Initialize against the existing engine SQLite file.
    pub fn new(
        core: Arc<Core<LevelStorage>>,
        folder: &Path,
        secrets: Option<Arc<ssdb_core::secrets::SecretBox>>,
        dir: PathBuf,
    ) -> Result<Self> {
        let db =
            rusqlite::Connection::open(folder.join("ssdiskdb-config.sqlite")).map_err(internal)?;
        db.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(internal)?;
        let manager = Manager::with_secrets(core.clone(), db, dir.clone(), false, secrets)
            .map_err(internal)?;
        Ok(Self {
            core,
            manager: Arc::new(manager),
            dir,
        })
    }
    pub(crate) fn path(&self, name: &str) -> Result<PathBuf> {
        if name.len() > 188
            || !name.ends_with(".ssdbak")
            || !name
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            || !name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(bad("Invalid backup name"));
        }
        let path = self.dir.join(name);
        if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(bad("Backup name cannot be a symbolic link"));
        }
        Ok(path)
    }
    /// A private temporary folder in the backups folder (removed when dropped) and the
    /// file path to use in it, for StreamFileOut and StreamFileIn. Its name starts with a
    /// dot, so listings, which only show valid backup names, never include it.
    pub(crate) fn stream_file(&self) -> Result<(tempfile::TempDir, PathBuf)> {
        std::fs::create_dir_all(&self.dir).map_err(internal)?;
        let dir = tempfile::Builder::new()
            .prefix(".stream-")
            .tempdir_in(&self.dir)
            .map_err(internal)?;
        let path = dir.path().join("file");
        Ok((dir, path))
    }
    pub(crate) async fn write(&self, path: &Path, opt: &Json) -> Result<Json> {
        let start = self.core.now();
        let result = self
            .core
            .backup_with_key(path, opt["compress"] != false, secret(opt))
            .await
            .map_err(internal)?;
        let mut report = inspect_backup(path).map_err(internal)?;
        report["sha256"] = json!(result.sha256);
        report["durationMs"] = json!(self.core.now() - start);
        Ok(report)
    }
    pub(crate) async fn restore(&self, path: &Path, opt: &Json) -> Result<Json> {
        let m = mode(opt, Mode::Replace)?;
        let start = self.core.now();
        let result = self
            .core
            .restore(path, secret(opt), m)
            .await
            .map_err(internal)?;
        Ok(
            json!({"path":path,"mode":if m==Mode::Replace{"replace"}else{"merge"},"restored":result.restored,"skippedExpired":result.skipped_expired,"durationMs":self.core.now()-start}),
        )
    }
    pub(crate) async fn verify(&self, path: &Path, opt: &Json) -> Result<Json> {
        let path = path.to_owned();
        let key = secret(opt);
        tokio::task::spawn_blocking(move||{
            let mut report=match inspect_backup(&path){Ok(r)=>r,Err(e)=>return json!({"path":path,"ok":false,"checksumOk":false,"contentVerified":false,"error":e.to_string()})};
            if report["encrypted"]==true&&key.is_none(){return report;}
            match verify_backup(&path,key.as_ref()){Ok(_)=>{report["contentVerified"]=json!(true);},Err(e)=>{report["ok"]=json!(false);report["error"]=json!(e.to_string());}}
            report
        }).await.map_err(internal)
    }
    pub(crate) async fn export(&self, path: &Path) -> Result<Json> {
        let records = self.core.export_data(path).await.map_err(internal)?;
        Ok(json!({"path":path,"records":records}))
    }
    pub(crate) async fn import(&self, path: &Path, opt: &Json) -> Result<Json> {
        let r = self
            .core
            .import_data(path, mode(opt, Mode::Merge)?)
            .await
            .map_err(internal)?;
        Ok(json!({"path":path,"imported":r.restored,"skippedExpired":r.skipped_expired}))
    }
    fn schedule(&self) -> Result<Json> {
        let (s, last) = self.manager.status().map_err(internal)?;
        let date = |t: u64| {
            time::OffsetDateTime::from_unix_timestamp_nanos(t as i128 * 1000000)
                .ok()
                .and_then(|d| {
                    d.format(&time::format_description::well_known::Rfc3339)
                        .ok()
                })
        };
        let mut v = json!({"enabled":s.enabled,"intervalMinutes":s.interval_minutes,"keep":s.keep,"upload":s.upload,"encrypted":std::env::var("SSDISKDB_BACKUP_PASSPHRASE").is_ok_and(|s|!s.is_empty())});
        if let Some(t) = last.and_then(date) {
            v["lastRunAt"] = json!(t);
        }
        if s.enabled {
            if let Some(t) = date(last.map_or(self.core.now(), |t| t + s.interval_minutes * 60000))
            {
                v["nextRunAt"] = json!(t);
            }
        }
        if let Some(e) = self.manager.last_error() {
            v["lastError"] = json!(e);
        }
        Ok(v)
    }
    pub(crate) fn status(&self) -> Result<Json> {
        self.schedule()
    }
    async fn storage_action(&self, action: &str, name: &str) -> Result<()> {
        let storage = self.manager.storage_settings().map_err(internal)?;
        let file = self.path(name)?;
        let name = name.to_owned();
        let action = action.to_owned();
        tokio::task::spawn_blocking(move || {
            let client = ObjectStorage::new(&storage).map_err(internal)?;
            match action.as_str() {
                "upload" => client.upload(&file, &name).map_err(internal),
                "fetch" => client.download(&name, &file).map(|_| ()).map_err(internal),
                "delete" => client.remove(&name).map_err(internal),
                _ => Err(bad("Unknown storage operation")),
            }
        })
        .await
        .map_err(internal)?
    }
    async fn list(&self) -> Result<Json> {
        let mut entries = std::collections::BTreeMap::<String, Json>::new();
        if self.dir.exists() {
            for entry in std::fs::read_dir(&self.dir).map_err(internal)? {
                let entry = entry.map_err(internal)?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if self.path(&name).is_err() || !entry.file_type().map_err(internal)?.is_file() {
                    continue;
                }
                let meta = inspect_backup(&entry.path());
                let item = match meta {
                    Ok(m) => {
                        json!({"name":name,"bytes":m["bytes"],"createdAt":m["createdAt"],"records":m["records"],"encrypted":m["encrypted"],"places":["local"]})
                    }
                    Err(e) => {
                        json!({"name":name,"bytes":entry.metadata().map_err(internal)?.len(),"error":e.to_string(),"places":["local"]})
                    }
                };
                entries.insert(name, item);
            }
        }
        let mut storage = self.manager.storage_settings().map_err(internal)?;
        let mut report = json!({"directory":self.dir,"schedule":self.schedule()?});
        if !storage.is_null() {
            let copy = storage.clone();
            let listing = tokio::task::spawn_blocking(move || ObjectStorage::new(&copy)?.list())
                .await
                .map_err(internal)?;
            match listing {
                Ok(objects) => {
                    for o in objects {
                        if self.path(&o.name).is_err() {
                            continue;
                        }
                        if let Some(item) = entries.get_mut(&o.name) {
                            item["places"] = json!(["local", "remote"]);
                        } else {
                            entries.insert(o.name.clone(),json!({"name":o.name,"bytes":o.bytes,"createdAt":o.modified_at,"places":["remote"]}));
                        }
                    }
                }
                Err(e) => report["storageError"] = json!(e.to_string()),
            }
            if let Some(o) = storage.as_object_mut() {
                o.remove("secretAccessKey");
                o.remove("sessionToken");
            }
            report["storage"] = storage;
        }
        let mut rows = entries.into_values().collect::<Vec<_>>();
        rows.sort_by(|a, b| b["createdAt"].as_str().cmp(&a["createdAt"].as_str()));
        report["backups"] = json!(rows);
        Ok(report)
    }
    pub(crate) async fn run(&self, action: &str, input: &Json, confirmed: bool) -> Result<Json> {
        match action {
            "list" => return self.list().await,
            "connect" => {
                self.manager
                    .connect_storage(input["storage"].clone())
                    .await
                    .map_err(internal)?;
                return Ok(Json::Null);
            }
            "disconnect" => {
                self.manager.disconnect_storage().await.map_err(internal)?;
                return Ok(Json::Null);
            }
            "schedule" => {
                let s = &input["schedule"];
                self.manager
                    .set_schedule(Schedule {
                        enabled: s["enabled"] == true,
                        interval_minutes: s["intervalMinutes"]
                            .as_u64()
                            .ok_or_else(|| bad("Invalid interval"))?,
                        keep: s["keep"].as_u64().ok_or_else(|| bad("Invalid retention"))? as usize,
                        upload: s["upload"] == true,
                    })
                    .map_err(internal)?;
                return Ok(Json::Null);
            }
            _ => {}
        }
        let _guard = self.manager.exclusive().await;
        let name = input["name"].as_str().unwrap_or("");
        match action {
            "create" => {
                let name = format!("ssdiskdb-{}.ssdbak", stamp()?);
                let path = self.path(&name)?;
                let r = self.write(&path, input).await?;
                if input["upload"] == true {
                    self.storage_action("upload", &name).await?;
                }
                Ok(json!({"name":name,"records":r["records"],"bytes":r["bytes"]}))
            }
            "upload" | "fetch" => {
                self.storage_action(action, name).await?;
                Ok(Json::Null)
            }
            "delete" => {
                if input["place"] == "remote" {
                    self.storage_action("delete", name).await?;
                } else if input["place"] == "local" {
                    std::fs::remove_file(self.path(name)?).map_err(internal)?;
                } else {
                    return Err(bad("Invalid backup location"));
                }
                Ok(Json::Null)
            }
            "restore" => {
                if !confirmed {
                    return Err(bad("restore requires confirmation"));
                }
                let path = self.path(name)?;
                if !path.exists() {
                    self.storage_action("fetch", name).await?;
                }
                let verified = self.verify(&path, input).await?;
                if verified["ok"] != true || verified["contentVerified"] != true {
                    return Err(bad("This backup cannot be restored"));
                }
                let safety = format!("before-restore-{}.ssdbak", stamp()?);
                let opt = if verified["encrypted"] == true {
                    input.clone()
                } else {
                    json!({})
                };
                self.write(&self.path(&safety)?, &opt).await?;
                let mut r = self.restore(&path, input).await?;
                r["safetyBackup"] = json!(safety);
                Ok(r)
            }
            _ => Err(bad("Unknown backup action")),
        }
    }
}
