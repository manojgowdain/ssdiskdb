---
title: "SSDiskDB Rust Client: Install, Connect and Use It"
description: "The async SSDiskDB client for Rust and Tokio: connect with an ssdiskdb:// address over gRPC or HTTP, call every operation, use serde types, handle errors."
keywords: ["SSDiskDB Rust","Rust key value database client","ssdiskdb crate","Tokio persistent cache client","SSDiskDB Rust SDK"]
slug: /sdks/rust/
sidebar_position: 4
---

:::note
The Rust client comes with SSDiskDB 1.0 and is **not on crates.io yet**. To try it, use the folder [`rust-sdk/`](https://github.com/manojgowdain/ssdiskdb/tree/main/rust-sdk) as a path dependency.
:::

The Rust client talks to an SSDiskDB server over gRPC, or over HTTP or HTTPS if you ask for it. It has every data operation, is async on [Tokio](https://tokio.rs), and converts your types with serde. It needs Rust 1.88 or newer. It contains no database engine, so you need a running server.

## Install {#install}

```toml
[dependencies]
ssdiskdb = "1.0"
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

HTTP is the crate feature `http`, on by default; `default-features = false` leaves only gRPC.

## Connect {#connect}

Register your application on the server machine. `my-app` is the server ID, which names your namespace; the command prints the API key.

```bash
ssdiskdb server add my-app
ssdiskdb start
```

```rust
use serde::{Deserialize, Serialize};
use ssdiskdb::{Client, SetOptions, Value};
use std::time::Duration;

#[derive(Serialize, Deserialize)]
struct User {
    name: String,
}

#[tokio::main]
async fn main() -> ssdiskdb::Result<()> {
    let db = Client::connect("ssdiskdb://<api-key>@localhost:8972/my-app").await?;

    let asha = Value::json(&User { name: "Asha".into() })?;
    db.set_with("user:1", asha, SetOptions::new().ttl(Duration::from_secs(60))).await?;
    match db.get_as::<User>("user:1").await? {
        Some(user) => println!("{}", user.name),
        None => println!("no such user"),
    }
    Ok(())
}
```

`Client::connect` checks the server and the API key at once; `Client::with_options` only connects on the first call. Clones of a `Client` share one connection, so create one and clone it into your tasks. A broken gRPC connection is opened again by the next call, and the connection closes when the last clone is dropped.

| URL | Meaning |
| --- | --- |
| `ssdiskdb://<api-key>@<host>/<server-id>` | gRPC with TLS on port 443: a public address. |
| `ssdiskdb://<api-key>@<host>:<port>/<server-id>` | gRPC to that port (the server's is 8972). TLS, except to this computer; `?tls=true` or `?tls=false` at the end overrides it. |
| `ssdiskdb://…` with `Options::transport(Transport::Http)` or `Transport::Https` | The HTTP API; the server's port is 8971. Without a port, 443 for HTTPS and 80 for HTTP. |
| `ssdiskdb+grpc://…`, `ssdiskdb+http://…`, `ssdiskdb+https://…` | The 0.x forms: ports 8972 and 8971 unless given, and TLS with `+https` only. |
| `https://<host>:<port>` with `Options::api_key` and `Options::server_id` | HTTPS, also for a path behind a proxy. |

Without TLS the API key and the data are not encrypted: use that on a trusted network only. The API key is part of the URL, so read the URL from the environment or a secret store and keep it out of your source code. The client never puts the key in an error or in `Debug` output.

```rust
use ssdiskdb::{Client, Options, Transport};
use std::time::Duration;

let url = std::env::var("SSDISKDB_URL")?;
let options = Options::new()
    .transport(Transport::Https)
    .timeout(Duration::from_secs(5)) // per call; 30 seconds unless set
    .root_certificates(std::fs::read("private-ca.pem")?); // instead of the system's
let db = Client::connect_with(&url, options).await?;
```

Other options: `api_key`, `server_id`, `connect_timeout` (5 seconds unless set) and `identity` (a client certificate).

## Operations {#operations}

Methods are named after the server's operations: `hset`, `zrange`, `lpush`, `sadd`, `xadd`, `jsonset` and so on. A missing key, field, member or path is `None`.

```rust
use ssdiskdb::{Check, Client, Operation, RateLimit, ScanKeysOptions, ScoreRange};
use std::time::Duration;

let views = db.incr("views").await?;

db.hset("profile", "role", "admin", None).await?;
let profile = db.hgetall("profile").await?; // BTreeMap<String, Value>

db.zset("scores", "asha", 10.0, None).await?;
let top = db.zrevrange_with_scores("scores", 0, 9).await?;
let above_five = db.zrangebyscore("scores", ScoreRange::new("(5", "+inf")).await?;

db.rpush("jobs", ["resize", "upload"]).await?;
let job = db.lpop("jobs").await?;

let mut keys = db.scan_iter(ScanKeysOptions::new().matching("user:*"));
while let Some(key) = keys.next().await? {
    println!("{key}");
}

// All or nothing, and only if the check holds:
let result = db
    .atomic(vec![Check::equals("stock", 5)], vec![Operation::incr("stock", -1), Operation::set("order:1", "reserved")])
    .await?;

let swapped = db.cas("version", Some(1.into()), 2, None).await?; // compare and set
let created = db.cas("version", None, 1, None).await?; // only if it does not exist

// Rate limiting: 100 requests a minute per user (token bucket)
let answer = db.rate_limit("api:user:1", RateLimit::new(100, Duration::from_secs(60))).await?;
if !answer.allowed {
    println!("too many requests, retry in {:?}", answer.retry_after);
}
```

Things to know:

- Values are `Value`: null, booleans, numbers, text, bytes, lists and objects. Most Rust types convert with `into()`; `Value::json`, `set_json`, `Value::decode` and `get_as` convert your own types with [serde](https://serde.rs).
- `&[u8]` and `Vec<u8>` are bytes, and come back unchanged as the whole value of a string key, hash field or JSON document. The server does not keep bytes **inside** lists, sets, stream fields or objects. Encode them yourself there, for example with base64.
- The server's numbers are doubles. An integer that would be rounded (above 2^53 - 1) is an error; store it as text.
- `mset`, `mget`, `mdelete`, `batch`, `cas` and the keys of `atomic` work on string keys (and hash fields in `atomic`), not on lists, sets and so on.
- `MULTI`/`EXEC` is not available to remote clients. Use `atomic`.
- `flush` and `flushall` delete your namespace only.

## Errors {#errors}

| Error | Meaning |
| --- | --- |
| `Error::Authentication` | The server refused the API key or server ID. |
| `Error::Config` | The URL or an option is wrong. |
| `Error::Operation` | The server refused or failed the operation; `status` is 400 for a mistake in the request, 413 for a request over the server's limits, otherwise 500. |
| `Error::Connection` | The server is unreachable, or the connection failed or timed out (`timeout`). |
| `Error::Value` | A value cannot be stored unchanged, or does not convert to the type you asked for. |
| `Error::Answer` | The answer did not come from an SSDiskDB server, or cannot be read. |

If the connection fails after a write was sent, nobody can tell whether the server applied it. The client does not repeat it: it returns `Error::Connection` with `outcome_unknown` set, and you decide. A read that loses its connection is repeated once. Dropping the future of a call, for example in `tokio::select!`, stops waiting; a write already sent may still be applied.

## Related documentation {#related}

- [Connection strings](/guides/connection-strings/)
- [API reference](/api/): every operation with its arguments and answer
- [All official clients](/sdks/)
- [Authentication and server IDs](/security/authentication/)
