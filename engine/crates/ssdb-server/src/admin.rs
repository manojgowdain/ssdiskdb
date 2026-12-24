//! Private engine administration service.
// Tonic's RPC contract requires Status by value, including generated bindings.
#![allow(clippy::result_large_err)]
use crate::catalog::catalog;
use sha2::{Digest, Sha256};
use ssdb_core::{
    core::{Core, CoreError},
    value::Value,
};
use ssdb_storage::LevelStorage;
use std::{io::Write, path::Path, pin::Pin, sync::Arc};
use subtle::ConstantTimeEq;
use tonic::{Request, Response, Status};

/// Generated admin contract.
#[allow(missing_docs)]
pub mod proto {
    tonic::include_proto!("ssdiskdb.admin.v1");
}
use proto::ss_disk_db_admin_server::{SsDiskDbAdmin, SsDiskDbAdminServer};
use proto::*;
type Rpc<T> = Result<Response<T>, Status>;

/// Initialize a persistent private token (32 random bytes encoded as lowercase hex).
///
/// A new token is written to a private temporary file and renamed, so `admin.token` is
/// never seen half written. The caller holds the lock on the data folder.
pub fn token_file(folder: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let path = folder.join("admin.token");
    match std::fs::symlink_metadata(&path) {
        Ok(found) if found.file_type().is_symlink() => {
            return Err("Admin token cannot be a symbolic link".into());
        }
        // Earlier builds could be killed between creating the file and writing it: an
        // empty file never held a token, so it is replaced.
        Ok(found) if found.len() > 0 => {
            restrict(&path)?;
            let token = std::fs::read_to_string(&path)?.trim().to_owned();
            if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Invalid admin token".into());
            }
            return Ok(token);
        }
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    let temporary = folder.join("admin.token.tmp");
    // Left behind by an engine that was killed here.
    match std::fs::remove_file(&temporary) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary)?;
    restrict(&temporary)?;
    let mut random = [0u8; 32];
    getrandom::fill(&mut random)?;
    let token = random
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    file.write_all(token.as_bytes())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&temporary, &path)?;
    Ok(token)
}
fn restrict(path: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let name = std::process::Command::new("whoami.exe")
            .creation_flags(0x08000000)
            .output()?;
        if !name.status.success() {
            return Err(std::io::Error::other("Cannot determine engine identity"));
        }
        let name = String::from_utf8_lossy(&name.stdout);
        let result = std::process::Command::new("icacls.exe")
            .creation_flags(0x08000000)
            .arg(path)
            .args([
                "/inheritance:r",
                "/grant:r",
                &format!("{}:(F)", name.trim()),
            ])
            .output()?;
        if !result.status.success() {
            return Err(std::io::Error::other(
                "Cannot restrict admin token permissions",
            ));
        }
    }
    Ok(())
}
fn status(e: CoreError) -> Status {
    match e.name() {
        "TypeError" | "RangeError" | "SyntaxError" => Status::invalid_argument(e.message()),
        _ => Status::internal(e.message()),
    }
}
fn report(v: Value) -> Rpc<JsonReport> {
    Ok(Response::new(JsonReport {
        json: crate::wire::encode(&v),
    }))
}
fn json_report(v: serde_json::Value) -> Rpc<JsonReport> {
    Ok(Response::new(JsonReport {
        json: v.to_string(),
    }))
}
fn options(s: &str) -> Result<serde_json::Value, Status> {
    serde_json::from_str(if s.is_empty() { "{}" } else { s })
        .map_err(|e| Status::invalid_argument(e.to_string()))
}
fn internal(e: impl std::fmt::Display) -> Status {
    Status::internal(e.to_string())
}
fn fn_result(v: Value) -> Rpc<CallResult> {
    Ok(Response::new(CallResult {
        result_json: crate::wire::encode(&v),
    }))
}
fn parse(s: &str) -> Result<Value, Status> {
    crate::errors::parse(if s.is_empty() { "[]" } else { s })
        .map(Value::from_wire)
        .map_err(Status::invalid_argument)
}
fn optional(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}
fn field<'a>(o: &'a Value, key: &str) -> Option<&'a Value> {
    match o {
        Value::Object(items) => items.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}
fn positive(v: Option<&Value>, name: &str) -> Result<Option<u64>, Status> {
    match v {
        None | Some(Value::Undefined) => Ok(None),
        Some(Value::Number(n)) if *n >= 1. && *n <= 9007199254740991. && n.fract() == 0. => {
            Ok(Some(*n as u64))
        }
        _ => Err(Status::invalid_argument(format!(
            "{name} must be a positive integer"
        ))),
    }
}
/// The separate loopback admin service.
#[derive(Clone)]
pub struct AdminService {
    core: Arc<Core<LevelStorage>>,
    token: [u8; 32],
    auth_store: Arc<crate::auth::AuthStore>,
    backups: crate::admin_backup::Backups,
    listeners: Listeners,
    stop: tokio::sync::watch::Sender<bool>,
    activity: crate::http::Activity,
    folder: std::path::PathBuf,
}
impl AdminService {
    /// Create a service using a hash of its bearer token.
    #[allow(clippy::too_many_arguments)] // Explicitly provide the engine's shared dependencies.
    pub(crate) fn new(
        core: Arc<Core<LevelStorage>>,
        token: &str,
        auth_store: Arc<crate::auth::AuthStore>,
        backups: crate::admin_backup::Backups,
        listeners: Listeners,
        stop: tokio::sync::watch::Sender<bool>,
        activity: crate::http::Activity,
        folder: std::path::PathBuf,
    ) -> Self {
        Self {
            core,
            auth_store,
            backups,
            listeners,
            stop,
            activity,
            folder,
            token: Sha256::digest(token.as_bytes()).into(),
        }
    }
    /// Configure admin message limits.
    pub fn service(self) -> SsDiskDbAdminServer<Self> {
        SsDiskDbAdminServer::new(self)
            .max_decoding_message_size(16 * 1024 * 1024)
            .max_encoding_message_size(16 * 1024 * 1024)
    }
    fn auth<T>(&self, r: &Request<T>) -> Result<(), Status> {
        let key = r
            .metadata()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .ok_or_else(|| Status::unauthenticated("Authentication required"))?;
        if !bool::from(self.token.ct_eq(&Sha256::digest(key.as_bytes())[..])) {
            return Err(Status::unauthenticated("Invalid admin token"));
        }
        let actor = r
            .metadata()
            .get("x-ssdiskdb-actor")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("local");
        tracing::debug!(actor, "Admin operation authenticated");
        Ok(())
    }
}
#[tonic::async_trait]
impl SsDiskDbAdmin for AdminService {
    async fn info(&self, r: Request<InfoRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        report(
            self.core
                .info(r.into_inner().count_keys)
                .await
                .map_err(status)?,
        )
    }
    async fn health(&self, r: Request<Empty>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        report(self.core.health().await.map_err(status)?)
    }
    async fn usage(&self, r: Request<UsageRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let options = parse(&r.into_inner().options_json)?;
        let top = positive(field(&options, "top"), "top")?.map(|n| n as usize);
        let max = positive(field(&options, "maxRecords"), "maxRecords")?;
        report(self.core.usage(max, top).await.map_err(status)?)
    }
    async fn stats(&self, r: Request<Empty>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let mut stats: serde_json::Value = serde_json::from_str(&crate::wire::encode(
            &self.core.stats().await.map_err(status)?,
        ))
        .map_err(internal)?;
        let counts = self.core.latency_buckets();
        stats["performance"] = serde_json::json!({
            "sampledAtMs":self.core.now(),
            "process":crate::telemetry::sample(),
            "latencyHistogram":{"upperBoundsMs":(0..counts.len()).map(|i|(i as f64/4.).exp2()/1000.).collect::<Vec<_>>(),"counts":counts.to_vec()}
        });
        json_report(stats)
    }
    async fn metrics_text(&self, r: Request<Empty>) -> Rpc<Text> {
        self.auth(&r)?;
        Ok(Response::new(Text {
            text: self.core.metrics_text().await.map_err(status)?,
        }))
    }
    async fn check_integrity(&self, r: Request<CheckIntegrityRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        report(
            self.core
                .check_integrity(r.into_inner().repair)
                .await
                .map_err(status)?,
        )
    }
    async fn compact(&self, r: Request<Empty>) -> Rpc<Empty> {
        self.auth(&r)?;
        self.core.compact().await.map_err(status)?;
        Ok(Response::new(Empty {}))
    }
    async fn set_read_only(&self, r: Request<SetReadOnlyRequest>) -> Rpc<Empty> {
        self.auth(&r)?;
        let r = r.into_inner();
        self.core
            .set_read_only(r.read_only, optional(r.reason).as_deref());
        Ok(Response::new(Empty {}))
    }
    async fn cache_stats(&self, r: Request<Empty>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        report(self.core.cache_stats())
    }
    async fn cache_invalidate(&self, r: Request<CachePrefixRequest>) -> Rpc<Count> {
        self.auth(&r)?;
        Ok(Response::new(Count {
            count: self.core.cache_clear(&r.into_inner().key_prefix) as u64,
        }))
    }
    async fn cache_warm(&self, r: Request<CacheWarmRequest>) -> Rpc<Count> {
        self.auth(&r)?;
        let r = r.into_inner();
        Ok(Response::new(Count {
            count: self
                .core
                .cache_warm(&r.key_prefix, (r.limit != 0).then_some(r.limit as usize))
                .await
                .map_err(status)? as u64,
        }))
    }
    async fn keys_page(&self, r: Request<KeysPageRequest>) -> Rpc<KeysPageResponse> {
        self.auth(&r)?;
        let r = r.into_inner();
        let options = ssdb_core::scan::KeyPageOptions {
            limit: (r.limit != 0).then_some(r.limit as f64),
            cursor: optional(r.cursor),
            search: optional(r.search),
            r#type: optional(r.r#type),
            namespace: optional(r.namespace),
        };
        let p = self
            .core
            .get_all_keys_page(&options)
            .await
            .map_err(status)?;
        Ok(Response::new(KeysPageResponse {
            last_page: p.cursor.is_none(),
            cursor: p.cursor.unwrap_or_default(),
            entries: p
                .entries
                .into_iter()
                .map(|e| KeyEntry {
                    key: e.key,
                    value_json: crate::wire::encode(&e.value),
                    has_expiry: e.expires_at.is_some(),
                    expires_at_ms: e.expires_at.unwrap_or(0) as i64,
                })
                .collect(),
        }))
    }
    async fn call_unscoped(&self, r: Request<CallUnscopedRequest>) -> Rpc<CallResult> {
        self.auth(&r)?;
        let r = r.into_inner();
        let name = &r.method;
        let op = crate::catalog::find_data(name)
            .ok_or_else(|| Status::invalid_argument(format!("Unknown operation: {name}")))?;
        let Value::Array(args) = parse(&r.args_json)? else {
            return Err(Status::invalid_argument("Arguments must be a JSON array"));
        };
        if r.read_only && !op.read_only {
            return Err(Status::permission_denied(format!(
                "{name} is not allowed for read-only accounts"
            )));
        }
        if op.requires_confirmation && !r.confirmed {
            return Err(Status::invalid_argument(format!(
                "{name} requires confirmation"
            )));
        }
        if crate::added::category(name).is_some() {
            return fn_result(
                crate::added::call(&self.core, "", name, &args)
                    .await
                    .map_err(status)?,
            );
        }
        fn_result(
            ssdb_core::dispatch::dispatch(&self.core, name, &args)
                .await
                .map_err(status)?,
        )
    }
    async fn flush(&self, r: Request<ConfirmRequest>) -> Rpc<Empty> {
        self.auth(&r)?;
        if !r.into_inner().confirmed {
            return Err(Status::invalid_argument("flush requires confirmation"));
        }
        self.core.flush().await.map_err(status)?;
        Ok(Response::new(Empty {}))
    }
    async fn catalog(&self, r: Request<Empty>) -> Rpc<CatalogResponse> {
        self.auth(&r)?;
        let spec: serde_json::Value =
            serde_json::from_str(include_str!("../../../../api-spec/openapi.json")).unwrap();
        let operations = crate::catalog::data_operations()
            .map(|op| {
                let desc = &spec["paths"][format!("/v1/{}", op.name)]["post"];
                if let Some(category) = crate::added::category(&op.name) {
                    return Operation {
                        name: op.name.clone(),
                        category: category.into(),
                        read_only: op.read_only,
                        requires_confirmation: false,
                        admin_only: false,
                        dashboard_visible: true,
                        maintenance: false,
                        example_args_json: crate::added::example(&op.name).into(),
                    };
                }
                Operation {
                    name: op.name.clone(),
                    category: desc["tags"][0].as_str().unwrap_or("").into(),
                    read_only: op.read_only,
                    requires_confirmation: op.requires_confirmation,
                    admin_only: op.admin_only,
                    dashboard_visible: op.name != "getAllKeys",
                    maintenance: false,
                    example_args_json:
                        desc["requestBody"]["content"]["application/json"]["example"].to_string(),
                }
            })
            .chain(catalog().admin.iter().map(|op| Operation {
                name: op.name.clone(),
                category: "Maintenance".into(),
                read_only: matches!(
                    op.name.as_str(),
                    "info" | "health" | "usage" | "metricsText" | "cacheStats" | "backupStatus"
                ),
                requires_confirmation: op.requires_confirmation,
                admin_only: true,
                dashboard_visible: false,
                maintenance: true,
                example_args_json: "[]".into(),
            }))
            .collect();
        Ok(Response::new(CatalogResponse { operations }))
    }
    async fn manage_backups(&self, r: Request<ManageBackupsRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let r = r.into_inner();
        json_report(
            self.backups
                .run(&r.action, &options(&r.input_json)?, r.confirmed)
                .await?,
        )
    }
    async fn backup_now(&self, r: Request<Empty>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let input =
            serde_json::json!({"passphrase":std::env::var("SSDISKDB_BACKUP_PASSPHRASE").ok()});
        json_report(self.backups.run("create", &input, false).await?)
    }
    async fn backup_status(&self, r: Request<Empty>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        json_report(self.backups.status()?)
    }
    async fn backup_to_file(&self, r: Request<FileOperationRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let r = r.into_inner();
        json_report(
            self.backups
                .write(Path::new(&r.path), &options(&r.options_json)?)
                .await?,
        )
    }
    async fn restore_from_file(&self, r: Request<FileOperationRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let r = r.into_inner();
        if !r.confirmed {
            return Err(Status::invalid_argument("restore requires confirmation"));
        }
        json_report(
            self.backups
                .restore(Path::new(&r.path), &options(&r.options_json)?)
                .await?,
        )
    }
    async fn verify_backup_file(&self, r: Request<FileOperationRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let r = r.into_inner();
        json_report(
            self.backups
                .verify(Path::new(&r.path), &options(&r.options_json)?)
                .await?,
        )
    }
    async fn export_data(&self, r: Request<FileOperationRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        json_report(self.backups.export(Path::new(&r.into_inner().path)).await?)
    }
    async fn import_data(&self, r: Request<FileOperationRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let r = r.into_inner();
        if !r.confirmed {
            return Err(Status::invalid_argument("import requires confirmation"));
        }
        json_report(
            self.backups
                .import(Path::new(&r.path), &options(&r.options_json)?)
                .await?,
        )
    }
    async fn list_servers(&self, r: Request<Empty>) -> Rpc<ServerList> {
        self.auth(&r)?;
        Ok(Response::new(ServerList {
            servers: self.auth_store.list_servers().map_err(internal)?,
        }))
    }
    async fn upsert_server(&self, r: Request<UpsertServerRequest>) -> Rpc<Server> {
        self.auth(&r)?;
        let r = r.into_inner();
        Ok(Response::new(
            self.auth_store
                .upsert_server_with(
                    &r.address,
                    &r.api_key,
                    &r.status,
                    self.core.now(),
                    r.scopes_json.as_deref(),
                    r.keep_key,
                )
                .map_err(|e| Status::invalid_argument(e.to_string()))?,
        ))
    }
    async fn remove_server(&self, r: Request<ServerAddress>) -> Rpc<Removed> {
        self.auth(&r)?;
        Ok(Response::new(Removed {
            removed: self
                .auth_store
                .remove_server(&r.into_inner().address)
                .map_err(internal)?,
        }))
    }
    async fn toggle_server_blocked(&self, r: Request<ServerAddress>) -> Rpc<Server> {
        self.auth(&r)?;
        Ok(Response::new(
            self.auth_store
                .change_server(&r.into_inner().address, false)
                .map_err(internal)?
                .ok_or_else(|| Status::not_found("Unknown server"))?,
        ))
    }
    async fn reissue_server_key(&self, r: Request<ServerAddress>) -> Rpc<Server> {
        self.auth(&r)?;
        Ok(Response::new(
            self.auth_store
                .change_server(&r.into_inner().address, true)
                .map_err(internal)?
                .ok_or_else(|| Status::not_found("Unknown server"))?,
        ))
    }
    async fn client_activity(&self, r: Request<Empty>) -> Rpc<ClientActivityResponse> {
        self.auth(&r)?;
        Ok(Response::new(ClientActivityResponse {
            clients: self
                .activity
                .lock()
                .unwrap()
                .iter()
                .map(|(identity, time)| ClientSeen {
                    identity: identity.clone(),
                    last_seen_ms: *time as i64,
                })
                .collect(),
        }))
    }
    async fn rate_limit_activity(&self, r: Request<TopRequest>) -> Rpc<JsonReport> {
        self.auth(&r)?;
        let top = r.into_inner().top;
        report(
            self.core
                .rate_limit_activity((top != 0).then_some(top as usize)),
        )
    }
    async fn pub_sub_channels(&self, r: Request<PatternRequest>) -> Rpc<ChannelList> {
        self.auth(&r)?;
        let pattern = r.into_inner().pattern;
        let counts =
            self.core
                .pubsub_channel_counts(if pattern.is_empty() { "*" } else { &pattern });
        Ok(Response::new(ChannelList {
            channels: counts.iter().map(|(channel, _)| channel.clone()).collect(),
            counts: counts
                .into_iter()
                .map(|(channel, subscribers)| ChannelSubscribers {
                    channel,
                    subscribers: subscribers as u64,
                })
                .collect(),
        }))
    }
    async fn publish(&self, r: Request<PublishRequest>) -> Rpc<Count> {
        self.auth(&r)?;
        let r = r.into_inner();
        Ok(Response::new(Count {
            count: self.core.publish(&r.channel, &r.message) as u64,
        }))
    }
    async fn get_listeners(&self, r: Request<Empty>) -> Rpc<Listeners> {
        self.auth(&r)?;
        Ok(Response::new(self.listeners.clone()))
    }
    async fn set_tls_certificate(&self, r: Request<TlsCertificate>) -> Rpc<Empty> {
        self.auth(&r)?;
        let r = r.into_inner();
        axum_server::tls_rustls::RustlsConfig::from_pem(
            r.cert_pem.as_bytes().to_vec(),
            r.key_pem.as_bytes().to_vec(),
        )
        .await
        .map_err(|e| Status::invalid_argument(e.to_string()))?;
        let mut file = tempfile::NamedTempFile::new_in(&self.folder).map_err(internal)?;
        restrict(file.path()).map_err(internal)?;
        serde_json::to_writer(
            &mut file,
            &serde_json::json!({"cert":r.cert_pem,"key":r.key_pem}),
        )
        .map_err(internal)?;
        file.as_file().sync_all().map_err(internal)?;
        file.persist(self.folder.join("admin-tls.json"))
            .map_err(internal)?;
        Ok(Response::new(Empty {}))
    }
    async fn clear_tls_certificate(&self, r: Request<Empty>) -> Rpc<Empty> {
        self.auth(&r)?;
        match std::fs::remove_file(self.folder.join("admin-tls.json")) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(internal(e)),
        };
        Ok(Response::new(Empty {}))
    }
    async fn shutdown(&self, r: Request<Empty>) -> Rpc<Empty> {
        self.auth(&r)?;
        let _ = self.stop.send(true);
        Ok(Response::new(Empty {}))
    }
    type DownloadBackupStream =
        Pin<Box<dyn tokio_stream::Stream<Item = Result<FileChunk, Status>> + Send>>;
    async fn download_backup(
        &self,
        r: Request<BackupFileRequest>,
    ) -> Rpc<Self::DownloadBackupStream> {
        self.auth(&r)?;
        use tokio::io::AsyncReadExt;
        let request = r.into_inner();
        let path = self.backups.path(&request.name)?;
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        if request.place == "remote" {
            use std::io::Read;
            let backups = self.backups.clone();
            tokio::task::spawn_blocking(move || {
                let stream = || -> Result<(), Status> {
                    let settings = backups.manager.storage_settings().map_err(internal)?;
                    let client = ssdb_core::object_storage::ObjectStorage::new(&settings)
                        .map_err(internal)?;
                    let mut source = client.open(&request.name).map_err(internal)?;
                    let expected = source.content_length();
                    let mut transferred = 0u64;
                    let mut buffer = vec![0; 65536];
                    while !tx.is_closed() {
                        let n = source.read(&mut buffer).map_err(internal)?;
                        if n == 0 {
                            if expected.is_some_and(|size| size != transferred) {
                                return Err(Status::data_loss("Truncated remote backup"));
                            }
                            break;
                        }
                        transferred += n as u64;
                        if tx
                            .blocking_send(Ok(FileChunk {
                                data: buffer[..n].to_vec(),
                            }))
                            .is_err()
                        {
                            break;
                        }
                    }
                    Ok(())
                };
                if let Err(err) = stream() {
                    let _ = tx.blocking_send(Err(err));
                }
            });
            return Ok(Response::new(Box::pin(
                tokio_stream::wrappers::ReceiverStream::new(rx),
            )));
        }
        if !request.place.is_empty() && request.place != "local" {
            return Err(Status::invalid_argument("Invalid backup location"));
        }
        let mut file = tokio::fs::File::open(path).await.map_err(|err| {
            if err.kind() == std::io::ErrorKind::NotFound {
                Status::not_found("Backup not found")
            } else {
                internal(err)
            }
        })?;
        tokio::spawn(async move {
            let mut buffer = vec![0; 65536];
            loop {
                match file.read(&mut buffer).await {
                    Ok(0) => break,
                    Ok(n) => {
                        if tx
                            .send(Ok(FileChunk {
                                data: buffer[..n].to_vec(),
                            }))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(internal(e))).await;
                        break;
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(rx),
        )))
    }
    type SubscribeEventsStream =
        Pin<Box<dyn tokio_stream::Stream<Item = Result<PubSubEvent, Status>> + Send>>;
    async fn subscribe_events(
        &self,
        r: Request<SubscribeRequest>,
    ) -> Rpc<Self::SubscribeEventsStream> {
        self.auth(&r)?;
        let patterns = r.into_inner().patterns;
        let mut subscription = self.core.psubscribe_any(&patterns);
        let mut stop = self.stop.subscribe();
        let core = self.core.clone();
        let (tx, rx) = tokio::sync::mpsc::channel(128);
        tokio::spawn(async move {
            while !*stop.borrow() {
                tokio::select! {
                    _=stop.changed()=>break,
                    _=tx.closed()=>break,
                    item=subscription.recv()=>{
                        let Some(m)=item else{break;};
                        let message=String::from_utf8_lossy(&m.payload).into_owned();
                        if tx.try_send(Ok(PubSubEvent{channel:m.channel,message,at_ms:core.now() as i64})).is_err(){break;}
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(rx),
        )))
    }
    type StreamFileOutStream =
        Pin<Box<dyn tokio_stream::Stream<Item = Result<StreamFileChunk, Status>> + Send>>;
    async fn stream_file_out(
        &self,
        r: Request<StreamFileRequest>,
    ) -> Rpc<Self::StreamFileOutStream> {
        self.auth(&r)?;
        use tokio::io::AsyncReadExt;
        let r = r.into_inner();
        let (dir, path) = self.backups.stream_file()?;
        let mut report = match r.operation.as_str() {
            "backup" => {
                self.backups
                    .write(&path, &options(&r.options_json)?)
                    .await?
            }
            "export" => self.backups.export(&path).await?,
            _ => {
                return Err(Status::invalid_argument(
                    "operation must be backup or export",
                ));
            }
        };
        if let Some(o) = report.as_object_mut() {
            o.remove("path");
        }
        let mut file = tokio::fs::File::open(&path).await.map_err(internal)?;
        let (tx, rx) = tokio::sync::mpsc::channel(4);
        tokio::spawn(async move {
            // The temporary folder lives until the last byte is sent (or the caller leaves).
            let _dir = dir;
            let mut buffer = vec![0; 65536];
            loop {
                match file.read(&mut buffer).await {
                    Ok(0) => {
                        let _ = tx
                            .send(Ok(StreamFileChunk {
                                data: vec![],
                                report_json: report.to_string(),
                            }))
                            .await;
                        break;
                    }
                    Ok(n) => {
                        let chunk = StreamFileChunk {
                            data: buffer[..n].to_vec(),
                            report_json: String::new(),
                        };
                        if tx.send(Ok(chunk)).await.is_err() {
                            break;
                        }
                    }
                    Err(e) => {
                        let _ = tx.send(Err(internal(e))).await;
                        break;
                    }
                }
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(rx),
        )))
    }
    async fn stream_file_in(
        &self,
        r: Request<tonic::Streaming<StreamFileUpload>>,
    ) -> Rpc<JsonReport> {
        self.auth(&r)?;
        use tokio::io::AsyncWriteExt;
        let mut stream = r.into_inner();
        let first = stream
            .message()
            .await?
            .ok_or_else(|| Status::invalid_argument("Missing operation"))?;
        let operation = first.operation.clone();
        if !matches!(operation.as_str(), "restore" | "verify" | "import") {
            return Err(Status::invalid_argument(
                "operation must be restore, verify or import",
            ));
        }
        if operation != "verify" && !first.confirmed {
            return Err(Status::invalid_argument(format!(
                "{operation} requires confirmation"
            )));
        }
        let opt = options(&first.options_json)?;
        let (_dir, path) = self.backups.stream_file()?;
        let mut file = tokio::fs::File::create(&path).await.map_err(internal)?;
        file.write_all(&first.data).await.map_err(internal)?;
        while let Some(chunk) = stream.message().await? {
            if !chunk.operation.is_empty() || !chunk.options_json.is_empty() {
                return Err(Status::invalid_argument(
                    "operation and options may only be supplied once",
                ));
            }
            file.write_all(&chunk.data).await.map_err(internal)?;
        }
        file.sync_all().await.map_err(internal)?;
        drop(file);
        let mut report = match operation.as_str() {
            "restore" => self.backups.restore(&path, &opt).await?,
            "verify" => self.backups.verify(&path, &opt).await?,
            _ => self.backups.import(&path, &opt).await?,
        };
        if let Some(o) = report.as_object_mut() {
            o.remove("path");
        }
        json_report(report)
    }
    async fn upload_backup(&self, r: Request<tonic::Streaming<UploadChunk>>) -> Rpc<Empty> {
        self.auth(&r)?;
        use tokio::io::AsyncWriteExt;
        let mut stream = r.into_inner();
        let first = stream
            .message()
            .await?
            .ok_or_else(|| Status::invalid_argument("Missing backup name"))?;
        let path = self.backups.path(&first.name)?;
        let _guard = self.backups.manager.exclusive().await;
        let folder = path
            .parent()
            .ok_or_else(|| Status::invalid_argument("Invalid backup location"))?;
        tokio::fs::create_dir_all(folder).await.map_err(internal)?;
        let tmp = tempfile::NamedTempFile::new_in(folder).map_err(internal)?;
        let mut file = tokio::fs::File::from_std(tmp.reopen().map_err(internal)?);
        file.write_all(&first.data).await.map_err(internal)?;
        while let Some(chunk) = stream.message().await? {
            if !chunk.name.is_empty() {
                return Err(Status::invalid_argument(
                    "Backup name may only be supplied once",
                ));
            }
            file.write_all(&chunk.data).await.map_err(internal)?;
        }
        file.sync_all().await.map_err(internal)?;
        drop(file);
        let report = self
            .backups
            .verify(tmp.path(), &serde_json::json!({}))
            .await?;
        if report["ok"] != true {
            return Err(Status::invalid_argument("Invalid backup file"));
        }
        tmp.persist_noclobber(path).map_err(|err| {
            if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                Status::already_exists("Backup already exists")
            } else {
                internal(err)
            }
        })?;
        Ok(Response::new(Empty {}))
    }
}

#[cfg(test)]
mod token_tests {
    use super::token_file;

    #[test]
    fn token_is_kept_and_leaves_no_temporary_file() {
        let folder = tempfile::tempdir().unwrap();
        let token = token_file(folder.path()).unwrap();
        assert_eq!(token.len(), 64);
        assert_eq!(token_file(folder.path()).unwrap(), token);
        assert!(!folder.path().join("admin.token.tmp").exists());
    }

    #[test]
    fn start_after_being_killed_while_creating_the_token() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("admin.token");
        std::fs::write(&path, "").unwrap();
        std::fs::write(folder.path().join("admin.token.tmp"), "0123").unwrap();
        let token = token_file(folder.path()).unwrap();
        assert_eq!(token.len(), 64);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), token);
        assert!(!folder.path().join("admin.token.tmp").exists());
    }

    #[test]
    fn damaged_token_is_refused_and_kept() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("admin.token");
        std::fs::write(&path, "not a token").unwrap();
        assert!(token_file(folder.path()).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "not a token");
    }

    #[cfg(unix)]
    #[test]
    fn token_is_private_and_never_a_link() {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("admin.token");
        token_file(folder.path()).unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        std::fs::remove_file(&path).unwrap();
        std::os::unix::fs::symlink(folder.path().join("elsewhere"), &path).unwrap();
        assert!(token_file(folder.path()).is_err());
    }
}
