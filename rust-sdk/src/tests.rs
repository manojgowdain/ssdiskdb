//! Tests without a real server: URL rules, values, and the client against an
//! in-process fake. `tests/integration.rs` runs against SSDiskDB itself.
use crate::{
    config::parse,
    pb::{
        CallRequest, CallResponse, HandshakeRequest, HandshakeResponse,
        ss_disk_db_server::{SsDiskDb, SsDiskDbServer},
    },
    *,
};
use serde_json::json;
use std::{
    collections::HashSet,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    task::JoinHandle,
};
use tonic::{Request, Response, Status};

fn target(url: &str, options: &Options) -> String {
    match parse(url, options) {
        Ok(t) => {
            format!("{:?} {} {}{} {} {}", t.transport, if t.secure { "tls" } else { "plain" }, t.authority, t.path, t.api_key, t.server_id)
        }
        Err(Error::Config(_)) => "error".into(),
        Err(other) => format!("{other:?}"),
    }
}

#[test]
fn urls() {
    let plain = Options::new;
    for (url, options, want) in [
        ("ssdiskdb://k@db.example.com/app", plain(), "Grpc tls db.example.com:443 k app"),
        ("ssdiskdb://k@db.example.com:9000/app", plain(), "Grpc tls db.example.com:9000 k app"),
        ("ssdiskdb://k@localhost:8972/app", plain(), "Grpc plain localhost:8972 k app"),
        ("ssdiskdb://k@127.9.0.1:8972/::1", plain(), "Grpc plain 127.9.0.1:8972 k ::1"),
        ("ssdiskdb://k@[::1]:8972/app", plain(), "Grpc plain [::1]:8972 k app"),
        ("ssdiskdb://k@localhost/app", plain(), "Grpc tls localhost:443 k app"),
        ("ssdiskdb://k@10.0.0.5:8972/app?tls=false", plain(), "Grpc plain 10.0.0.5:8972 k app"),
        ("ssdiskdb://k@localhost:8972/app?tls=1", plain(), "Grpc tls localhost:8972 k app"),
        ("ssdiskdb://k%20@h/fe80::1%25eth0", plain(), "Grpc tls h:443 k%20 fe80::1%25eth0"),
        ("ssdiskdb+grpc://k@db.example.com/app", plain(), "Grpc plain db.example.com:8972 k app"),
        ("ssdiskdb+http://k@h/app", plain(), "Http plain h:8971 k app"),
        ("ssdiskdb+https://k@h/app", plain(), "Https tls h:8971 k app"),
        ("ssdiskdb://k@h/app", plain().transport(Transport::Http), "Http plain h:80 k app"),
        ("ssdiskdb://k@h/app", plain().transport(Transport::Https), "Https tls h:443 k app"),
        ("ssdiskdb://k@h:8971/app", plain().transport(Transport::Http), "Http plain h:8971 k app"),
        ("https://h/db/", plain().api_key("k").server_id("app"), "Https tls h:443/db k app"),
        ("http://h:8971", plain().api_key("k"), "Http plain h:8971 k Local"),
        ("ssdiskdb://k@h/app", plain().api_key("other").server_id("id"), "Grpc tls h:443 other id"),
        // Refused.
        ("http://h:8971", plain(), "error"),
        ("ssdiskdb+http://k@h/app", plain().transport(Transport::Grpc), "error"),
        ("ssdiskdb://k@h/app?tls=true", plain().transport(Transport::Http), "error"),
        ("ssdiskdb://k@h/app?tls=maybe", plain(), "error"),
        ("ssdiskdb://k@h/app?pool=3", plain(), "error"),
        ("ssdiskdb://k@h/app?key=abc", plain(), "error"),
        ("ssdiskdb+encry://k@h/app", plain(), "error"),
        ("ssdiskdb://h/app", plain(), "error"),
        ("ssdiskdb://k@h", plain(), "error"),
        ("ssdiskdb://k@h/", plain(), "error"),
        ("ssdiskdb://k@h/a/b", plain(), "error"),
        ("ssdiskdb://k@h/a#b", plain(), "error"),
        ("ssdiskdb://@h/app", plain(), "error"),
        ("ssdiskdb://k@h:0/app", plain(), "error"),
        ("ssdiskdb://k@h:70000/app", plain(), "error"),
        ("ssdiskdb://k@h:/app", plain(), "error"),
        ("ssdiskdb://k@h:+80/app", plain(), "error"),
        ("ssdiskdb://k@::1:80/app", plain(), "error"),
        ("ssdiskdb://k@h h/app", plain(), "error"),
        ("ssdiskdb://ké@h/app", plain(), "error"),
        ("redis://k@h/app", plain(), "error"),
        ("", plain(), "error"),
    ] {
        assert_eq!(target(url, &options), want, "{url}");
    }
}

#[tokio::test]
async fn secrets_are_not_shown() {
    let options = Options::new().api_key("secret-key").identity("secret-cert", "secret-key");
    assert!(!format!("{options:?}").contains("secret"));
    let db = Client::with_options("ssdiskdb://secret-key@localhost:1/app", Options::new()).unwrap();
    assert!(!format!("{db:?}").contains("secret"));
    for url in
        ["ssdiskdb://secret-key@h", "ssdiskdb://secret-key@h:0/a", "ssdiskdb://secret-key@h/a?tls=x", "ssdiskdb://secret-key@h/a?key=x"]
    {
        let error = Client::with_options(url, Options::new()).unwrap_err();
        assert!(!format!("{error} {error:?}").contains("secret"), "{error}");
    }
}

#[test]
fn values_round_trip() {
    let object = |entries: Vec<(&str, Value)>| Value::Object(entries.into_iter().map(|(k, v)| (k.into(), v)).collect());
    for (value, wire) in [
        (Value::Null, json!(null)),
        (true.into(), json!(true)),
        (42.into(), json!(42)),
        (1.5.into(), json!(1.5)),
        ("héllo".into(), json!("héllo")),
        (b"\x00\xff".into(), json!({"$ssdb": "buffer", "base64": "AP8="})),
        (vec![Value::Null, 1.into()].into(), json!([null, 1])),
        (object(vec![("a", b"x".into())]), json!({"a": {"$ssdb": "buffer", "base64": "eA=="}})),
        (object(vec![("$ssdb", "undefined".into())]), json!({"$ssdb": "object", "value": {"$ssdb": "undefined"}})),
    ] {
        assert_eq!(value.to_wire().unwrap(), wire);
        assert_eq!(Value::from_wire(wire).unwrap(), Some(value));
    }
    assert_eq!(Value::from_wire(json!({"$ssdb": "undefined"})).unwrap(), None);
    assert_eq!(Value::from_wire(json!([{"$ssdb": "undefined"}])).unwrap(), Some(vec![Value::Null].into()));
    for refused in [(1_i64 << 53).into(), i64::MIN.into(), f64::NAN.into(), vec![Value::from(f64::INFINITY)].into()] {
        assert!(matches!(Value::to_wire(&refused), Err(Error::Value(_))), "{refused:?}");
    }
}

#[test]
fn values_convert_with_serde() {
    #[derive(serde::Serialize, serde::Deserialize, PartialEq, Debug)]
    struct User {
        name: String,
        age: Option<u8>,
    }
    let user = User { name: "Asha".into(), age: None };
    assert_eq!(Value::json(&user).unwrap().decode::<User>().unwrap(), user);
    assert!(matches!(Value::from("text").decode::<User>(), Err(Error::Value(_))));
}

/// Answers `Call` by method name, and records what it was sent.
#[derive(Clone, Default)]
struct Fake {
    calls: Arc<Mutex<Vec<(String, String)>>>,
    peers: Arc<Mutex<HashSet<SocketAddr>>>,
}

#[tonic::async_trait]
impl SsDiskDb for Fake {
    async fn handshake(&self, request: Request<HandshakeRequest>) -> std::result::Result<Response<HandshakeResponse>, Status> {
        let accepted = request.metadata().get("authorization").is_some_and(|key| key == "Bearer good");
        let answer =
            HandshakeResponse { accepted, server_id: request.into_inner().server_id, server_version: "1.0.0".into(), ..Default::default() };
        if accepted { Ok(Response::new(answer)) } else { Err(Status::unauthenticated("bad key: wrong")) }
    }

    async fn call(&self, request: Request<CallRequest>) -> std::result::Result<Response<CallResponse>, Status> {
        self.peers.lock().unwrap().insert(request.remote_addr().unwrap());
        let CallRequest { method, args_json } = request.into_inner();
        self.calls.lock().unwrap().push((method.clone(), args_json));
        let result_json = match method.as_str() {
            "exists" | "incr" => return Err(Status::unavailable("going away")),
            "keys" => return Err(Status::invalid_argument("bad pattern for key good")),
            "append" => return Err(Status::resource_exhausted("too big")),
            "rename" => return Err(Status::internal("disk full")),
            "strlen" | "decr" => {
                tokio::time::sleep(Duration::from_secs(5)).await;
                "0"
            }
            "get" => r#"{"$ssdb":"undefined"}"#,
            "type" => "not json",
            _ => "true",
        };
        Ok(Response::new(CallResponse { result_json: result_json.into() }))
    }
}

async fn serve(address: &str) -> (Fake, SocketAddr, JoinHandle<()>) {
    let listener = TcpListener::bind(address).await.unwrap();
    let address = listener.local_addr().unwrap();
    let fake = Fake::default();
    let service = SsDiskDbServer::new(fake.clone());
    let task = tokio::spawn(async move {
        let incoming = tokio_stream::wrappers::TcpListenerStream::new(listener);
        tonic::transport::Server::builder().add_service(service).serve_with_incoming(incoming).await.unwrap();
    });
    (fake, address, task)
}

fn client(address: SocketAddr, options: Options) -> Client {
    Client::with_options(&format!("ssdiskdb://good@{address}/app"), options).unwrap()
}

#[tokio::test]
async fn grpc_answers_and_errors() {
    let (fake, address, _task) = serve("127.0.0.1:0").await;
    let db = Client::connect(&format!("ssdiskdb://good@{address}/app")).await.unwrap();
    assert_eq!(db.server_version(), Some("1.0.0"));
    assert_eq!(db.get("k").await, Ok(None));
    assert_eq!(db.set_with("k", b"\x01", SetOptions::new().ttl(Duration::from_micros(5)).if_not_exists()).await, Ok(true));
    let sent = fake.calls.lock().unwrap().pop().unwrap();
    assert_eq!(sent.0, "set");
    let sent: serde_json::Value = serde_json::from_str(&sent.1).unwrap();
    assert_eq!(sent, json!(["k", {"$ssdb": "buffer", "base64": "AQ=="}, {"ttl": 1, "nx": true}]));

    let operation = |action: &str, status, message: &str| Error::Operation { action: action.into(), status, message: message.into() };
    // The key of the client never appears in a message.
    assert_eq!(db.keys("*").await, Err(operation("keys", 400, "bad pattern for key <redacted>")));
    assert_eq!(db.append("k", "x").await, Err(operation("append", 413, "too big")));
    assert_eq!(db.rename("k", "x").await, Err(operation("rename", 500, "disk full")));
    assert!(matches!(db.key_type("k").await, Err(Error::Answer(_))));

    let wrong = Client::connect(&format!("ssdiskdb://wrong@{address}/app")).await;
    assert_eq!(wrong.unwrap_err(), Error::Authentication("bad key: <redacted>".into()));
}

#[tokio::test]
async fn only_reads_are_repeated() {
    let (fake, address, _task) = serve("127.0.0.1:0").await;
    let db = client(address, Options::new());
    let count = |method: &str| fake.calls.lock().unwrap().iter().filter(|call| call.0 == method).count();
    assert!(matches!(db.exists("k").await, Err(Error::Connection { outcome_unknown: false, .. })));
    assert_eq!(count("exists"), 2);
    assert!(matches!(db.incr("k").await, Err(Error::Connection { outcome_unknown: true, .. })));
    assert_eq!(count("incr"), 1);
}

#[tokio::test]
async fn timeouts() {
    let (_fake, address, _task) = serve("127.0.0.1:0").await;
    let db = client(address, Options::new().timeout(Duration::from_millis(100)));
    assert!(matches!(db.strlen("k").await, Err(Error::Connection { timeout: true, outcome_unknown: false, .. })));
    assert!(matches!(db.decr("k").await, Err(Error::Connection { timeout: true, outcome_unknown: true, .. })));
    // The connection stays usable.
    assert_eq!(db.get("k").await, Ok(None));
}

#[tokio::test(flavor = "multi_thread")]
async fn one_connection_under_load() {
    let (fake, address, _task) = serve("127.0.0.1:0").await;
    let db = client(address, Options::new());
    let tasks: Vec<_> = (0..200)
        .map(|_| {
            let db = db.clone();
            tokio::spawn(async move { db.set("k", 1).await })
        })
        .collect();
    for task in tasks {
        task.await.unwrap().unwrap();
    }
    assert_eq!(fake.calls.lock().unwrap().len(), 200);
    assert_eq!(fake.peers.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn dropping_the_last_clone_closes_the_connection() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let db = client(listener.local_addr().unwrap(), Options::new());
    let clone = db.clone();
    let call = tokio::spawn(async move { clone.get("k").await });
    let (mut socket, _) = listener.accept().await.unwrap();
    let mut buffer = [0; 1024];
    assert!(socket.read(&mut buffer).await.unwrap() > 0);
    call.abort();
    drop(db);
    let closed = async { while socket.read(&mut buffer).await.is_ok_and(|n| n > 0) {} };
    tokio::time::timeout(Duration::from_secs(5), closed).await.expect("the connection stayed open");
}

#[tokio::test]
async fn reconnects_and_knows_what_was_not_sent() {
    // The fake runs in its own runtime, so that stopping it closes its connections.
    let start = |address: String| {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
        let (sender, receiver) = tokio::sync::oneshot::channel();
        runtime.spawn(async move {
            let (_fake, address, task) = serve(&address).await;
            sender.send(address).unwrap();
            task.await.unwrap();
        });
        (runtime, receiver)
    };
    let (runtime, address) = start("127.0.0.1:0".into());
    let address = address.await.unwrap();
    let db = client(address, Options::new().connect_timeout(Duration::from_secs(1)));
    db.set("k", 1).await.unwrap();
    runtime.shutdown_background();
    // Once the client has noticed, a write that cannot leave is not in doubt.
    let mut last = db.set("k", 1).await;
    for _ in 0..50 {
        if matches!(last, Err(Error::Connection { outcome_unknown: false, .. })) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        last = db.set("k", 1).await;
    }
    assert!(matches!(last, Err(Error::Connection { outcome_unknown: false, timeout: false, .. })), "{last:?}");
    let (runtime, ready) = start(address.to_string());
    ready.await.unwrap();
    db.set("k", 1).await.unwrap();
    runtime.shutdown_background();
}

/// Reads each request, then sends the next answer of the list, or closes the
/// connection for an empty one.
async fn http(answers: Vec<&'static str>) -> (SocketAddr, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let log = requests.clone();
    tokio::spawn(async move {
        for answer in answers {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 4096];
            loop {
                let read = socket.read(&mut buffer).await.unwrap();
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request);
                let Some((head, body)) = text.split_once("\r\n\r\n") else { continue };
                let length = head.lines().find_map(|line| line.strip_prefix("content-length: ")).map_or(0, |n| n.parse().unwrap());
                if body.len() >= length {
                    break;
                }
            }
            log.lock().unwrap().push(String::from_utf8(request).unwrap());
            if let Some((status, body)) = answer.split_once('|') {
                let text = format!("HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}", body.len());
                socket.write_all(text.as_bytes()).await.unwrap();
            }
        }
    });
    (address, requests)
}

#[tokio::test]
async fn http_requests_and_errors() {
    let answers = vec![
        r#"200 OK|{"result":{"$ssdb":"undefined"}}"#,
        "400 Bad Request|RPC Error: value is not an integer for good",
        "403 Forbidden|Invalid key",
        "502 Bad Gateway|proxy",
        "502 Bad Gateway|proxy",
        "200 OK|<html>",
        "", // closed: repeated because it is a read
        r#"200 OK|{"result":true}"#,
        "", // closed: not repeated because it is a write
    ];
    let (address, requests) = http(answers).await;
    let db = client(address, Options::new().transport(Transport::Http));
    assert_eq!(db.get("k").await, Ok(None));
    let request = requests.lock().unwrap()[0].clone();
    assert!(request.starts_with("POST /api/rpc HTTP/1.1\r\n"), "{request}");
    for part in ["x-api-key: good\r\n", "x-server-id: app\r\n", r#"{"action":"get","args":["k"],"wire":2}"#] {
        assert!(request.contains(part), "{part} in {request}");
    }
    let refused = Error::Operation { action: "incr".into(), status: 400, message: "value is not an integer for <redacted>".into() };
    assert_eq!(db.incr("k").await, Err(refused));
    assert_eq!(db.get("k").await, Err(Error::Authentication("Invalid key".into())));
    assert!(matches!(db.get("k").await, Err(Error::Connection { outcome_unknown: false, .. })));
    assert!(matches!(db.incr("k").await, Err(Error::Connection { outcome_unknown: true, .. })));
    assert!(matches!(db.get("k").await, Err(Error::Answer(_))));
    assert_eq!(db.exists("k").await, Ok(true));
    assert!(matches!(db.incr("k").await, Err(Error::Connection { outcome_unknown: true, .. })));
    assert_eq!(requests.lock().unwrap().len(), 9);
}

#[tokio::test]
async fn unreachable_or_not_grpc() {
    let free = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
    for transport in [Transport::Grpc, Transport::Http] {
        let error = client(free, Options::new().transport(transport)).incr("k").await.unwrap_err();
        assert!(matches!(error, Error::Connection { outcome_unknown: false, timeout: false, .. }), "{error:?}");
    }
    let certificates = Options::new().root_certificates("x");
    assert!(matches!(Client::with_options("ssdiskdb://k@localhost:1/a", certificates), Err(Error::Config(_))));
}

#[test]
fn options_are_encoded() {
    assert_eq!(SetOptions::new().keep_ttl().if_exists().json(), json!({"keepTtl": true, "xx": true}));
    assert_eq!(ScanKeysOptions::new().matching("a*").key_type("hash").json(), json!({"match": "a*", "count": 100, "type": "hash"}));
    assert_eq!(ScoreRange::new("(1", 5).page(2, 3).json(true), json!({"offset": 2, "count": 3, "withScores": true}));
    assert_eq!(RateLimit::new(5, Duration::from_secs(1)).cost(0).json(), json!({"limit": 5, "period": 1000, "cost": 0}));
    assert_eq!(Check::exists("k", false).field("f").json(), Ok(json!({"key": "k", "field": "f", "exists": false})));
    let write = Operation::hset("h", "f", 1).ttl(Duration::from_secs(1));
    assert_eq!(write.json(), Ok(json!({"type": "hset", "key": "h", "field": "f", "value": 1, "ttl": 1000})));
    assert_eq!(BitOperation::Set(3, true).json(), json!({"operation": "SET", "offset": 3, "value": 1}));
}
