//! Typed SSDiskDB gRPC API.
// Tonic's RPC contract requires Status by value, including generated bindings.
#![allow(clippy::result_large_err)]
use crate::{auth::AuthStore, rpc};
use ssdb_core::{
    core::{Core, CoreError},
    value::Value,
};
use ssdb_storage::LevelStorage;
use std::{pin::Pin, sync::Arc};
use tonic::{Request, Response, Status};

/// Generated v1 data contract.
#[allow(missing_docs)]
pub mod proto {
    tonic::include_proto!("ssdiskdb.v1");
}
use proto::ss_disk_db_server::{SsDiskDb, SsDiskDbServer};
use proto::*;

/// Public gRPC service.
#[derive(Clone)]
pub struct DataService {
    core: Arc<Core<LevelStorage>>,
    auth: Arc<AuthStore>,
}
type Grpc<T> = Result<Response<T>, Status>;
fn status(e: CoreError) -> Status {
    match &e {
        CoreError::Type(_) | CoreError::Range(_) | CoreError::Syntax(_) => {
            Status::invalid_argument(e.message())
        }
        CoreError::Forbidden(_) => Status::permission_denied(e.message()),
        CoreError::Limited(_) => Status::resource_exhausted(e.message()),
        CoreError::Storage(s) if matches!(s.kind(), ssdb_storage::ErrorKind::LockConflict) => {
            Status::failed_precondition(e.message())
        }
        _ => Status::internal("Internal database error"),
    }
}
fn pubsub_status(e: ssdb_core::pubsub::PubSubError) -> Status {
    use ssdb_core::pubsub::PubSubError::*;
    match e {
        InvalidSubject(_) => Status::invalid_argument(e.to_string()),
        NoResponders => Status::unavailable(e.to_string()),
        Timeout => Status::deadline_exceeded(e.to_string()),
    }
}
fn pubsub_message(m: ssdb_core::pubsub::Message) -> PubSubMessage {
    PubSubMessage {
        subject: m.channel,
        payload: m.payload,
        reply_to: m.reply_to.unwrap_or_default(),
    }
}
fn string(s: impl Into<String>) -> Value {
    Value::String(s.into())
}
fn object(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Object(entries.into_iter().map(|(k, v)| (k.into(), v)).collect())
}
fn array(values: Vec<Value>) -> Value {
    Value::Array(values)
}
fn ttl(has: bool, ms: f64) -> Value {
    if has {
        object([("ttl", Value::Number(ms))])
    } else {
        object([])
    }
}
fn encode(value: Value) -> proto::Value {
    match value {
        Value::Bytes(payload) => proto::Value {
            encoding: 1,
            payload,
        },
        v => proto::Value {
            encoding: 0,
            payload: v.to_storage_json().into_bytes(),
        },
    }
}
fn decode(value: Option<proto::Value>) -> Result<Value, Status> {
    let value = value.ok_or_else(|| Status::invalid_argument("A protobuf value is required"))?;
    if value.encoding == 1 {
        return Ok(Value::Bytes(value.payload));
    }
    let text = String::from_utf8_lossy(&value.payload);
    let parsed = ssdb_core::js_json::parse(&text)
        .map_err(|_| Status::invalid_argument("The protobuf JSON value is malformed"))?;
    Ok(Value::from_js(parsed))
}
fn found(value: Value) -> GetResponse {
    if value == Value::Undefined {
        GetResponse {
            found: false,
            value: None,
        }
    } else {
        GetResponse {
            found: true,
            value: Some(encode(value)),
        }
    }
}
fn number(value: Value) -> Result<f64, Status> {
    match value {
        Value::Number(n) => Ok(n),
        _ => Err(Status::internal("Internal database error")),
    }
}
fn boolean(value: Value) -> Result<bool, Status> {
    match value {
        Value::Bool(b) => Ok(b),
        _ => Err(Status::internal("Internal database error")),
    }
}
fn mutation(value: Value) -> Grpc<MutationResponse> {
    Ok(Response::new(MutationResponse {
        affected: number(value)? as u32,
    }))
}
fn field<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(o) => o.iter().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}
fn entries(value: Value) -> Result<Vec<KeyValue>, Status> {
    let Value::Array(rows) = value else {
        return Err(Status::internal("Internal database error"));
    };
    rows.into_iter()
        .map(|row| {
            let key = match field(&row, "key") {
                Some(Value::String(s)) => s.clone(),
                _ => return Err(Status::internal("Internal database error")),
            };
            let data = field(&row, "value").cloned().unwrap_or(Value::Undefined);
            Ok(KeyValue {
                key,
                value: Some(encode(data)),
            })
        })
        .collect()
}
fn page(value: Value) -> Grpc<ScanResponse> {
    let cursor = match field(&value, "cursor") {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    };
    let rows = field(&value, "entries")
        .cloned()
        .ok_or_else(|| Status::internal("Internal database error"))?;
    Ok(Response::new(ScanResponse {
        has_more: !cursor.is_empty(),
        cursor,
        entries: entries(rows)?,
    }))
}
fn batch_limit(size: usize) -> Result<(), Status> {
    if size > 1000 {
        Err(Status::resource_exhausted(
            "Batch exceeds the 1000 operation limit",
        ))
    } else {
        Ok(())
    }
}
fn mset_entry(e: MSetEntry) -> Result<Value, Status> {
    let mut fields = vec![
        ("key".into(), string(e.key)),
        ("value".into(), decode(e.value)?),
    ];
    if e.has_ttl {
        fields.push(("ttl".into(), Value::Number(e.ttl_ms)));
    }
    Ok(Value::Object(fields))
}

impl DataService {
    /// Build a service sharing the engine and SQLite auth store.
    pub fn new(core: Arc<Core<LevelStorage>>, auth: Arc<AuthStore>) -> Self {
        Self { core, auth }
    }
    /// Configure message size limits for the public listener.
    pub fn service(self) -> SsDiskDbServer<Self> {
        SsDiskDbServer::new(self)
            .max_decoding_message_size(16 * 1024 * 1024)
            .max_encoding_message_size(16 * 1024 * 1024)
    }
    fn authorize<T>(
        &self,
        request: &Request<T>,
        expected: Option<&str>,
    ) -> Result<crate::access::Caller, Status> {
        let claim = request
            .metadata()
            .get("x-ssdiskdb-server-id")
            .and_then(|v| v.to_str().ok())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| Status::unauthenticated("Authentication required"))?;
        let secret = request
            .metadata()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split_once(' '))
            .filter(|(s, k)| s.eq_ignore_ascii_case("bearer") && !k.is_empty())
            .map(|(_, k)| k)
            .ok_or_else(|| Status::unauthenticated("Authentication required"))?;
        if expected.is_some_and(|id| !id.is_empty() && id != claim) {
            return Err(Status::permission_denied("Server identity mismatch"));
        }
        let ip = request
            .remote_addr()
            .map(|ip| ip.ip().to_string())
            .unwrap_or_default();
        self.auth
            .authorize(&ip, Some(claim), secret)
            .map_err(|_| Status::internal("Internal database error"))?
            .ok_or_else(|| Status::unauthenticated("Invalid API key or server registration"))
            .and_then(|caller| {
                // Over the key's request limit (step 13.4).
                caller.check_rate().map_err(status)?;
                Ok(caller)
            })
    }
    async fn run(
        &self,
        caller: &crate::access::Caller,
        name: &str,
        args: Vec<Value>,
    ) -> Result<Value, Status> {
        rpc::call(&self.core, caller, name, array(args))
            .await
            .map_err(status)
    }
}
#[tonic::async_trait]
impl SsDiskDb for DataService {
    async fn handshake(&self, r: Request<HandshakeRequest>) -> Grpc<HandshakeResponse> {
        self.authorize(&r, Some(&r.get_ref().server_id))?;
        Ok(Response::new(HandshakeResponse {
            accepted: true,
            server_id: r.into_inner().server_id,
            server_version: crate::VERSION.into(),
            api_versions: vec!["v1".into()],
        }))
    }
    async fn get(&self, r: Request<GetRequest>) -> Grpc<GetResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        Ok(Response::new(found(
            self.run(&id, "get", vec![string(r.key)]).await?,
        )))
    }
    async fn set(&self, r: Request<SetRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        mutation(
            self.run(
                &id,
                "set",
                vec![string(r.key), decode(r.value)?, ttl(r.has_ttl, r.ttl_ms)],
            )
            .await?,
        )
    }
    async fn delete(&self, r: Request<KeyRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        mutation(
            self.run(&id, "del", vec![string(r.into_inner().key)])
                .await?,
        )
    }
    async fn exists(&self, r: Request<KeyRequest>) -> Grpc<ExistsResponse> {
        let id = self.authorize(&r, None)?;
        Ok(Response::new(ExistsResponse {
            exists: boolean(
                self.run(&id, "exists", vec![string(r.into_inner().key)])
                    .await?,
            )?,
        }))
    }
    async fn incr(&self, r: Request<IncrRequest>) -> Grpc<IncrResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        Ok(Response::new(IncrResponse {
            value: number(
                self.run(
                    &id,
                    "incr",
                    vec![
                        string(r.key),
                        Value::Number(if r.amount == 0. || r.amount.is_nan() {
                            1.
                        } else {
                            r.amount
                        }),
                    ],
                )
                .await?,
            )?,
        }))
    }
    async fn expire(&self, r: Request<ExpireRequest>) -> Grpc<BoolResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        Ok(Response::new(BoolResponse {
            value: boolean(
                self.run(&id, "expire", vec![string(r.key), Value::Number(r.ttl_ms)])
                    .await?,
            )?,
        }))
    }
    async fn ttl(&self, r: Request<KeyRequest>) -> Grpc<TtlResponse> {
        let id = self.authorize(&r, None)?;
        Ok(Response::new(TtlResponse {
            ttl_ms: number(
                self.run(&id, "ttl", vec![string(r.into_inner().key)])
                    .await?,
            )? as i64,
        }))
    }
    async fn persist(&self, r: Request<KeyRequest>) -> Grpc<BoolResponse> {
        let id = self.authorize(&r, None)?;
        Ok(Response::new(BoolResponse {
            value: boolean(
                self.run(&id, "persist", vec![string(r.into_inner().key)])
                    .await?,
            )?,
        }))
    }
    async fn m_get(&self, r: Request<MGetRequest>) -> Grpc<MGetResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        batch_limit(r.keys.len())?;
        let value = self
            .run(
                &id,
                "mget",
                vec![array(r.keys.into_iter().map(string).collect())],
            )
            .await?;
        let Value::Array(rows) = value else {
            return Err(Status::internal("Internal database error"));
        };
        Ok(Response::new(MGetResponse {
            values: rows.into_iter().map(found).collect(),
        }))
    }
    async fn m_set(&self, r: Request<MSetRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        batch_limit(r.entries.len())?;
        let rows = r
            .entries
            .into_iter()
            .map(mset_entry)
            .collect::<Result<Vec<_>, _>>()?;
        mutation(self.run(&id, "mset", vec![array(rows)]).await?)
    }
    async fn m_delete(&self, r: Request<MDeleteRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        batch_limit(r.keys.len())?;
        mutation(
            self.run(
                &id,
                "mdelete",
                vec![array(r.keys.into_iter().map(string).collect())],
            )
            .await?,
        )
    }
    async fn batch(&self, r: Request<BatchRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        batch_limit(r.operations.len())?;
        let rows = r
            .operations
            .into_iter()
            .map(|op| match op.operation {
                Some(proto::batch_operation::Operation::Set(e)) => {
                    let Value::Object(mut v) = mset_entry(e)? else {
                        unreachable!()
                    };
                    v.insert(0, ("type".into(), string("set")));
                    Ok(Value::Object(v))
                }
                Some(proto::batch_operation::Operation::DeleteKey(key)) => {
                    Ok(object([("type", string("delete")), ("key", string(key))]))
                }
                None => Err(Status::invalid_argument("Invalid batch operation")),
            })
            .collect::<Result<Vec<_>, Status>>()?;
        mutation(self.run(&id, "batch", vec![array(rows)]).await?)
    }
    async fn hash_get(&self, r: Request<HashFieldRequest>) -> Grpc<GetResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        Ok(Response::new(found(
            self.run(&id, "hget", vec![string(r.name), string(r.field)])
                .await?,
        )))
    }
    async fn hash_set(&self, r: Request<HashSetRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        mutation(
            self.run(
                &id,
                "hset",
                vec![
                    string(r.name),
                    string(r.field),
                    decode(r.value)?,
                    ttl(r.has_ttl, r.ttl_ms),
                ],
            )
            .await?,
        )
    }
    async fn hash_delete(&self, r: Request<HashFieldRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        mutation(
            self.run(&id, "hdel", vec![string(r.name), string(r.field)])
                .await?,
        )
    }
    async fn z_get(&self, r: Request<ZMemberRequest>) -> Grpc<GetResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        Ok(Response::new(found(
            self.run(&id, "zget", vec![string(r.name), string(r.member)])
                .await?,
        )))
    }
    async fn z_set(&self, r: Request<ZSetRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        mutation(
            self.run(
                &id,
                "zset",
                vec![
                    string(r.name),
                    string(r.member),
                    Value::Number(r.score),
                    ttl(r.has_ttl, r.ttl_ms),
                ],
            )
            .await?,
        )
    }
    async fn z_delete(&self, r: Request<ZMemberRequest>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        mutation(
            self.run(&id, "zdel", vec![string(r.name), string(r.member)])
                .await?,
        )
    }
    async fn scan(&self, r: Request<ScanRequest>) -> Grpc<ScanResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        page(
            self.run(
                &id,
                "scan",
                vec![object([
                    ("prefix", string(r.prefix)),
                    (
                        "limit",
                        Value::Number(if r.limit == 0 { 100 } else { r.limit } as f64),
                    ),
                    (
                        "cursor",
                        if r.cursor.is_empty() {
                            Value::Undefined
                        } else {
                            string(r.cursor)
                        },
                    ),
                ])],
            )
            .await?,
        )
    }
    async fn get_all_keys_page(&self, r: Request<ScanRequest>) -> Grpc<ScanResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        let optional = |s: String| {
            if s.is_empty() {
                Value::Undefined
            } else {
                string(s)
            }
        };
        page(
            self.run(
                &id,
                "getAllKeysPage",
                vec![object([
                    (
                        "limit",
                        Value::Number(if r.limit == 0 { 100 } else { r.limit } as f64),
                    ),
                    ("cursor", optional(r.cursor)),
                    ("search", optional(r.search)),
                    ("type", optional(r.r#type)),
                ])],
            )
            .await?,
        )
    }
    async fn get_all_keys(&self, r: Request<Empty>) -> Grpc<KeyListResponse> {
        let id = self.authorize(&r, None)?;
        Ok(Response::new(KeyListResponse {
            entries: entries(self.run(&id, "getAllKeys", vec![]).await?)?,
        }))
    }
    async fn stats(&self, r: Request<Empty>) -> Grpc<StatsResponse> {
        let id = self.authorize(&r, None)?;
        let v = self.run(&id, "stats", vec![]).await?;
        let n = |key| match field(&v, key) {
            Some(Value::Number(n)) => *n as u64,
            _ => 0,
        };
        Ok(Response::new(StatsResponse {
            reads: n("reads"),
            writes: n("writes"),
            deletes: n("deletes"),
            expired_keys: n("expiredKeys"),
            cache_hits: n("cacheHits"),
            cache_misses: n("cacheMisses"),
            operations_per_second: n("operationsPerSecond"),
            active_connections: n("activeConnections"),
            bytes_read: n("bytesRead"),
            bytes_written: n("bytesWritten"),
            ttl_cleanup_runs: n("ttlCleanupRuns"),
            ttl_cleanup_keys_deleted: n("ttlCleanupKeysDeleted"),
        }))
    }
    async fn flush(&self, r: Request<Empty>) -> Grpc<MutationResponse> {
        let id = self.authorize(&r, None)?;
        self.run(&id, "flush", vec![]).await?;
        Ok(Response::new(MutationResponse { affected: 1 }))
    }
    async fn publish(&self, r: Request<PublishRequest>) -> Grpc<PublishResponse> {
        let id = self.authorize(&r, None)?;
        id.rules.check_publish().map_err(status)?;
        let r = r.into_inner();
        let receivers = self
            .core
            .publish_subject(
                &ssdb_core::keys::server_namespace_prefix(&id.id),
                &r.subject,
                r.payload,
                (!r.reply_to.is_empty()).then_some(r.reply_to.as_str()),
            )
            .map_err(pubsub_status)?;
        Ok(Response::new(PublishResponse {
            receivers: receivers as u64,
        }))
    }
    type SubscribeStream =
        Pin<Box<dyn tokio_stream::Stream<Item = Result<PubSubMessage, Status>> + Send>>;
    async fn subscribe(&self, r: Request<SubscribeRequest>) -> Grpc<Self::SubscribeStream> {
        let id = self.authorize(&r, None)?;
        id.rules.check_subscribe().map_err(status)?;
        let mut subscription = self
            .core
            .subscribe_subjects(
                &ssdb_core::keys::server_namespace_prefix(&id.id),
                &r.into_inner().subjects,
            )
            .map_err(pubsub_status)?;
        let (tx, rx) = tokio::sync::mpsc::channel(128);
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tx.closed() => return,
                    m = subscription.recv() => match m {
                        Some(m) => {
                            if tx.send(Ok(pubsub_message(m))).await.is_err() {
                                return;
                            }
                        }
                        None => break,
                    },
                }
            }
            if subscription.closed() == Some(ssdb_core::pubsub::Closed::SlowConsumer) {
                let _ = tx
                    .send(Err(Status::resource_exhausted(
                        "slow consumer: the subscriber fell too far behind",
                    )))
                    .await;
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(rx),
        )))
    }
    async fn request(&self, r: Request<PublishRequest>) -> Grpc<PubSubMessage> {
        let id = self.authorize(&r, None)?;
        id.rules.check_publish().map_err(status)?;
        let r = r.into_inner();
        let timeout =
            (r.timeout_ms > 0).then(|| std::time::Duration::from_millis(r.timeout_ms.into()));
        self.core
            .request(
                &ssdb_core::keys::server_namespace_prefix(&id.id),
                &r.subject,
                r.payload,
                timeout,
            )
            .await
            .map(|m| Response::new(pubsub_message(m)))
            .map_err(pubsub_status)
    }
    type StreamScanStream =
        Pin<Box<dyn tokio_stream::Stream<Item = Result<KeyValue, Status>> + Send>>;
    async fn stream_scan(&self, r: Request<ScanRequest>) -> Grpc<Self::StreamScanStream> {
        let id = self.authorize(&r, None)?;
        id.rules.check_operation("scan", true).map_err(status)?;
        id.rules.check_whole_namespace("scan").map_err(status)?;
        let request = r.into_inner();
        let scope = crate::scope::Scope::for_caller(&id);
        let core = self.core.clone();
        let (tx, rx) = tokio::sync::mpsc::channel(32);
        tokio::spawn(async move {
            let mut options = ssdb_core::scan::ScanOptions {
                prefix: request.prefix,
                limit: if request.limit == 0 {
                    500.
                } else {
                    request.limit.min(5000) as f64
                },
                cursor: (!request.cursor.is_empty()).then_some(request.cursor),
            };
            loop {
                let value = match scope.scan(&core, options.clone()).await {
                    Ok(v) => v,
                    Err(e) => {
                        let _ = tx.send(Err(status(e))).await;
                        break;
                    }
                };
                let parsed = match page(value) {
                    Ok(p) => p.into_inner(),
                    Err(e) => {
                        let _ = tx.send(Err(e)).await;
                        break;
                    }
                };
                for row in parsed.entries {
                    if tx.send(Ok(row)).await.is_err() {
                        return;
                    }
                }
                if !parsed.has_more {
                    break;
                }
                options.cursor = Some(parsed.cursor);
            }
        });
        Ok(Response::new(Box::pin(
            tokio_stream::wrappers::ReceiverStream::new(rx),
        )))
    }
    async fn call(&self, r: Request<CallRequest>) -> Grpc<CallResponse> {
        let id = self.authorize(&r, None)?;
        let r = r.into_inner();
        let parsed = crate::errors::parse(if r.args_json.is_empty() {
            "[]"
        } else {
            &r.args_json
        })
        .map_err(Status::invalid_argument)?;
        let args = Value::from_wire(parsed);
        if matches!(
            r.method.as_str(),
            "batch" | "mset" | "msetnx" | "mget" | "mdelete"
        ) {
            if let Value::Array(items) = &args {
                if let Some(Value::Array(rows)) = items.first() {
                    batch_limit(rows.len())?;
                }
            }
        }
        let result = rpc::call(&self.core, &id, &r.method, args)
            .await
            .map_err(status)?;
        Ok(Response::new(CallResponse {
            result_json: crate::wire::encode(&result),
        }))
    }
}

#[cfg(test)]
mod pubsub_tests {
    use super::proto::ss_disk_db_client::SsDiskDbClient;
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::{Duration, timeout};

    struct Rig {
        grpc: std::net::SocketAddr,
        resp: std::net::SocketAddr,
        core: Arc<Core<LevelStorage>>,
        auth: Arc<AuthStore>,
        _stop: tokio::sync::watch::Sender<bool>,
        _dir: tempfile::TempDir,
    }
    async fn rig() -> Rig {
        let dir = tempfile::tempdir().unwrap();
        let core = Arc::new(
            Core::<LevelStorage>::open_level(dir.path(), Default::default(), Default::default())
                .await
                .unwrap(),
        );
        let auth = Arc::new(AuthStore::open(dir.path()).unwrap());
        auth.upsert_server("s1", "key-one", "allowed", 0).unwrap();
        auth.upsert_server("s2", "key-two", "allowed", 0).unwrap();
        let grpc = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let grpc_address = grpc.local_addr().unwrap();
        let service = DataService::new(core.clone(), auth.clone()).service();
        tokio::spawn(
            tonic::transport::Server::builder()
                .add_service(service)
                .serve_with_incoming(tokio_stream::wrappers::TcpListenerStream::new(grpc)),
        );
        let resp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let resp_address = resp.local_addr().unwrap();
        let (stop, rx) = tokio::sync::watch::channel(false);
        tokio::spawn(crate::resp::serve(
            Some(resp),
            core.clone(),
            auth.clone(),
            Default::default(),
            rx,
        ));
        Rig {
            grpc: grpc_address,
            resp: resp_address,
            core,
            auth,
            _stop: stop,
            _dir: dir,
        }
    }
    async fn client(rig: &Rig) -> SsDiskDbClient<tonic::transport::Channel> {
        SsDiskDbClient::connect(format!("http://{}", rig.grpc))
            .await
            .unwrap()
    }
    fn signed<T>(id: &str, key: &str, body: T) -> Request<T> {
        let mut r = Request::new(body);
        r.metadata_mut()
            .insert("x-ssdiskdb-server-id", id.parse().unwrap());
        r.metadata_mut()
            .insert("authorization", format!("Bearer {key}").parse().unwrap());
        r
    }
    fn command(parts: &[&[u8]]) -> Vec<u8> {
        let mut out = format!("*{}\r\n", parts.len()).into_bytes();
        for p in parts {
            out.extend(format!("${}\r\n", p.len()).as_bytes());
            out.extend(*p);
            out.extend(b"\r\n");
        }
        out
    }
    async fn expect(stream: &mut TcpStream, needle: &[u8]) {
        let mut seen: Vec<u8> = vec![];
        let mut chunk = [0; 4096];
        timeout(Duration::from_secs(5), async {
            while !seen.windows(needle.len()).any(|w| w == needle) {
                let n = stream.read(&mut chunk).await.unwrap();
                assert!(n > 0, "closed");
                seen.extend(&chunk[..n]);
            }
        })
        .await
        .unwrap_or_else(|_| {
            panic!(
                "no {:?} in {:?}",
                String::from_utf8_lossy(needle),
                String::from_utf8_lossy(&seen)
            )
        });
    }
    async fn resp_as(rig: &Rig, id: &[u8], key: &[u8]) -> TcpStream {
        let mut s = TcpStream::connect(rig.resp).await.unwrap();
        s.write_all(&command(&[b"AUTH", id, key])).await.unwrap();
        expect(&mut s, b"+OK\r\n").await;
        s
    }
    /// Step 18.3: keys are checked in memory, and a change made through the
    /// engine applies to the very next request of an open connection.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_changed_key_is_refused_at_once_on_every_transport() {
        let rig = rig().await;
        let http = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_address = http.local_addr().unwrap();
        let app = crate::http::router(
            rig.core.clone(),
            None,
            rig.auth.clone(),
            vec![],
            Default::default(),
        )
        .into_make_service_with_connect_info::<std::net::SocketAddr>();
        tokio::spawn(async move { axum::serve(http, app).await });
        let mut grpc = client(&rig).await;
        let mut web = TcpStream::connect(http_address).await.unwrap();
        for change in ["blocked", "reissued", "removed"] {
            rig.auth
                .upsert_server("s1", "key-one", "allowed", 0)
                .unwrap();
            let get = || signed("s1", "key-one", GetRequest { key: "k".into() });
            let post = b"POST /v1/get HTTP/1.1\r\nHost: x\r\nX-Server-Id: s1\r\nX-API-Key: key-one\r\nContent-Type: application/json\r\nContent-Length: 5\r\n\r\n[\"k\"]";
            let mut redis = resp_as(&rig, b"s1", b"key-one").await;
            grpc.get(get()).await.unwrap();
            web.write_all(post).await.unwrap();
            expect(&mut web, b"HTTP/1.1 200").await;
            if change == "removed" {
                assert!(rig.auth.remove_server("s1").unwrap());
            } else {
                rig.auth.change_server("s1", change == "reissued").unwrap();
            }
            assert_eq!(
                grpc.get(get()).await.unwrap_err().code(),
                tonic::Code::Unauthenticated,
                "{change}"
            );
            web.write_all(post).await.unwrap();
            expect(&mut web, b"HTTP/1.1 403").await;
            redis.write_all(&command(&[b"GET", b"k"])).await.unwrap();
            expect(&mut redis, b"-NOAUTH").await;
        }
    }
    fn subscribe(subjects: &[&str]) -> SubscribeRequest {
        SubscribeRequest {
            subjects: subjects.iter().map(|s| s.to_string()).collect(),
        }
    }
    fn publish(subject: &str, payload: &[u8]) -> PublishRequest {
        PublishRequest {
            subject: subject.into(),
            payload: payload.to_vec(),
            ..Default::default()
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn resp_to_grpc_with_wildcards_and_namespaces() {
        let rig = rig().await;
        let mut c = client(&rig).await;
        let mut mine = c
            .subscribe(signed("s1", "key-one", subscribe(&["orders.*", "audit.>"])))
            .await
            .unwrap()
            .into_inner();
        let mut theirs = c
            .subscribe(signed("s2", "key-two", subscribe(&[">"])))
            .await
            .unwrap()
            .into_inner();
        let mut resp = resp_as(&rig, b"s1", b"key-one").await;
        resp.write_all(&command(&[b"PUBLISH", b"orders.new", b"\x00hi"]))
            .await
            .unwrap();
        expect(&mut resp, b":1\r\n").await;
        let m = timeout(Duration::from_secs(5), mine.message())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(
            (m.subject.as_str(), m.payload.as_slice()),
            ("orders.new", &b"\x00hi"[..])
        );
        resp.write_all(&command(&[b"PUBLISH", b"audit.eu.login", b"x"]))
            .await
            .unwrap();
        expect(&mut resp, b":1\r\n").await;
        let m = mine.message().await.unwrap().unwrap();
        assert_eq!(m.subject, "audit.eu.login");
        // One level only for '*'; s2 sees none of s1's messages.
        resp.write_all(&command(&[b"PUBLISH", b"orders.eu.new", b"x"]))
            .await
            .unwrap();
        expect(&mut resp, b":0\r\n").await;
        assert!(
            timeout(Duration::from_millis(200), theirs.message())
                .await
                .is_err()
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn grpc_to_resp_errors_and_cancel() {
        let rig = rig().await;
        let mut c = client(&rig).await;
        let mut resp = resp_as(&rig, b"s1", b"key-one").await;
        resp.write_all(&command(&[b"SUBSCRIBE", b"news"]))
            .await
            .unwrap();
        expect(&mut resp, b":1\r\n").await;
        let n = c
            .publish(signed("s1", "key-one", publish("news", b"hello")))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(n.receivers, 1);
        expect(&mut resp, b"$7\r\nmessage\r\n$4\r\nnews\r\n$5\r\nhello\r\n").await;
        // Another server's publish does not reach s1.
        let n = c
            .publish(signed("s2", "key-two", publish("news", b"x")))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(n.receivers, 0);
        // Bad subjects and missing auth.
        let e = c
            .publish(signed("s1", "key-one", publish("news.*", b"x")))
            .await
            .unwrap_err();
        assert_eq!(e.code(), tonic::Code::InvalidArgument);
        let e = c
            .subscribe(signed("s1", "key-one", subscribe(&["a..b"])))
            .await
            .err()
            .unwrap();
        assert_eq!(e.code(), tonic::Code::InvalidArgument);
        let e = c.publish(publish("news", b"x")).await.unwrap_err();
        assert_eq!(e.code(), tonic::Code::Unauthenticated);
        let e = c
            .publish(signed("s1", "wrong", publish("news", b"x")))
            .await
            .unwrap_err();
        assert_eq!(e.code(), tonic::Code::Unauthenticated);
        // Dropping a gRPC stream removes its listener.
        let before = rig.core.pubsub_stats().subscriptions;
        let stream = c
            .subscribe(signed("s1", "key-one", subscribe(&["gone"])))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(rig.core.pubsub_stats().subscriptions, before + 1);
        drop(stream);
        timeout(Duration::from_secs(5), async {
            while rig.core.pubsub_stats().subscriptions != before {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("listener stayed after cancel");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn request_reply_over_grpc() {
        let rig = rig().await;
        let mut c = client(&rig).await;
        let e = c
            .request(signed("s1", "key-one", publish("svc.echo", b"x")))
            .await
            .unwrap_err();
        assert_eq!(
            (e.code(), e.message()),
            (tonic::Code::Unavailable, "no responders")
        );
        // A gRPC responder answers on reply_to with Publish.
        let mut requests = c
            .subscribe(signed("s1", "key-one", subscribe(&["svc.*"])))
            .await
            .unwrap()
            .into_inner();
        let mut responder = c.clone();
        let task = tokio::spawn(async move {
            let m = requests.message().await.unwrap().unwrap();
            assert!(m.reply_to.starts_with("_INBOX."), "{}", m.reply_to);
            let mut answer = b"re:".to_vec();
            answer.extend(&m.payload);
            responder
                .publish(signed("s1", "key-one", publish(&m.reply_to, &answer)))
                .await
                .unwrap();
            requests
        });
        let reply = c
            .request(signed("s1", "key-one", publish("svc.echo", b"hi")))
            .await
            .unwrap()
            .into_inner();
        assert_eq!(reply.payload, b"re:hi");
        let _requests = task.await.unwrap();
        // Listener present, no answer: DEADLINE_EXCEEDED after timeout_ms.
        let started = std::time::Instant::now();
        let e = c
            .request(signed(
                "s1",
                "key-one",
                PublishRequest {
                    timeout_ms: 100,
                    ..publish("svc.quiet", b"")
                },
            ))
            .await
            .unwrap_err();
        assert_eq!(e.code(), tonic::Code::DeadlineExceeded);
        assert!(started.elapsed() < Duration::from_secs(3));
        let stats = rig.core.pubsub_stats();
        assert_eq!((stats.requests, stats.request_timeouts), (3, 1));
    }
}
