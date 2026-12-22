use crate::{
    Error, Options, Result, ScanKeysOptions, Transport,
    config::{self, Target},
    grpc::Grpc,
    value::Answer,
};
use serde_json::Value as Json;
use std::{
    fmt,
    sync::{Arc, OnceLock},
    time::Duration,
};

/// A client for one server and one server ID (namespace).
///
/// Clones share the connection, so create one client and clone it into your
/// tasks. The connection closes when the last clone is dropped.
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

struct Inner {
    wire: Wire,
    target: Target,
    timeout: Option<Duration>,
    version: OnceLock<String>,
}

enum Wire {
    Grpc(Grpc),
    #[cfg(feature = "http")]
    Http(crate::http::Http),
}

/// Whether a failed call may be repeated: a read once, a write never, because
/// the server could have applied it already.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Access {
    Read,
    Write,
}

impl fmt::Debug for Client {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let target = &self.inner.target;
        f.debug_struct("Client")
            .field("transport", &target.transport)
            .field("address", &target.authority)
            .field("server_id", &target.server_id)
            .finish_non_exhaustive()
    }
}

impl Client {
    /// Connects, and checks that the server accepts the API key.
    ///
    /// The URL is `ssdiskdb://<api-key>@<host>[:<port>]/<server-id>`: gRPC with
    /// TLS on port 443 if it has no port, otherwise gRPC on that port, with TLS
    /// unless the host is this computer. `?tls=true` or `?tls=false` at the end
    /// overrides that.
    pub async fn connect(url: &str) -> Result<Self> {
        Self::connect_with(url, Options::new()).await
    }

    /// [`Client::connect`] with options, for example to use HTTP.
    pub async fn connect_with(url: &str, options: Options) -> Result<Self> {
        let client = Self::with_options(url, options)?;
        client.handshake().await?;
        Ok(client)
    }

    /// Creates a client without contacting the server; the first call does.
    /// Must be called within a Tokio runtime.
    pub fn with_options(url: &str, options: Options) -> Result<Self> {
        let target = config::parse(url, &options)?;
        if !target.secure && (options.root_certificates.is_some() || options.identity.is_some()) {
            return Err(Error::Config("certificates need TLS: add ?tls=true to the connection URL, or use HTTPS".into()));
        }
        let wire = match target.transport {
            Transport::Grpc => Wire::Grpc(Grpc::new(target.clone(), &options)?),
            #[cfg(feature = "http")]
            Transport::Http | Transport::Https => Wire::Http(crate::http::Http::new(target.clone(), &options)?),
            #[cfg(not(feature = "http"))]
            Transport::Http | Transport::Https => {
                return Err(Error::Config("this build has no HTTP: enable the crate's \"http\" feature".into()));
            }
        };
        Ok(Self { inner: Arc::new(Inner { wire, target, timeout: options.timeout, version: OnceLock::new() }) })
    }

    /// Checks that the server is reachable and accepts the API key and server ID.
    pub async fn handshake(&self) -> Result<()> {
        let version = self
            .limit(Access::Read, async {
                match &self.inner.wire {
                    Wire::Grpc(grpc) => grpc.handshake().await,
                    #[cfg(feature = "http")]
                    Wire::Http(http) => http.handshake().await,
                }
            })
            .await?;
        let _ = self.inner.version.set(version);
        Ok(())
    }

    /// Marks this client as active in the server's dashboard. Nothing else depends on it.
    pub async fn heartbeat(&self) -> Result<()> {
        match &self.inner.wire {
            // The gRPC contract has no heartbeat; a handshake is an authenticated call too.
            Wire::Grpc(_) => self.handshake().await,
            #[cfg(feature = "http")]
            Wire::Http(http) => self.limit(Access::Read, http.heartbeat()).await,
        }
    }

    /// The server's version, known after connecting. `None` before that, and
    /// with a server older than 1.0.
    pub fn server_version(&self) -> Option<&str> {
        self.inner.version.get().map(String::as_str).filter(|version| !version.is_empty())
    }

    /// Runs an operation of the catalog. `args` are in the wire format.
    pub(crate) async fn call<T: Answer>(&self, access: Access, action: &str, args: Vec<Json>) -> Result<T> {
        let args = Json::Array(args).to_string();
        let answer = self
            .limit(access, async {
                match &self.inner.wire {
                    Wire::Grpc(grpc) => {
                        let text = grpc.call(access, action, args).await?;
                        serde_json::from_str(&text).map_err(|e| Error::Answer(e.to_string()))
                    }
                    #[cfg(feature = "http")]
                    Wire::Http(http) => http.call(access, action, args).await,
                }
            })
            .await?;
        T::read(answer)
    }

    /// Publishes a message on a subject (NATS rules: `*` one token, `>` the
    /// rest). Returns how many subscribers received it.
    pub async fn publish(&self, subject: &str, message: impl Into<Vec<u8>>) -> Result<u64> {
        let payload = message.into();
        self.limit(Access::Write, async {
            match &self.inner.wire {
                Wire::Grpc(grpc) => grpc.publish(subject, payload).await,
                #[cfg(feature = "http")]
                Wire::Http(http) => {
                    use base64::Engine;
                    let message = base64::engine::general_purpose::STANDARD.encode(&payload);
                    let answer =
                        http.post("publish", serde_json::json!({"subject": subject, "message": message, "encoding": "base64"})).await?;
                    answer.get("receivers").and_then(Json::as_u64).ok_or_else(|| Error::Answer("no receivers in the answer".into()))
                }
            }
        })
        .await
    }

    /// Sends a request to a subject and waits up to `timeout` for one reply.
    pub async fn request(&self, subject: &str, message: impl Into<Vec<u8>>, timeout: Duration) -> Result<Vec<u8>> {
        let payload = message.into();
        let ms = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX).max(1);
        let work = async {
            match &self.inner.wire {
                Wire::Grpc(grpc) => grpc.request_reply(subject, payload, ms).await,
                #[cfg(feature = "http")]
                Wire::Http(http) => {
                    use base64::Engine;
                    let engine = base64::engine::general_purpose::STANDARD;
                    let body =
                        serde_json::json!({"subject": subject, "message": engine.encode(&payload), "encoding": "base64", "timeoutMs": ms});
                    let answer = http.post("request", body).await?;
                    let text = answer.get("message").and_then(Json::as_str).unwrap_or_default();
                    if answer.get("encoding").and_then(Json::as_str) == Some("base64") {
                        engine.decode(text).map_err(|e| Error::Answer(e.to_string()))
                    } else {
                        Ok(text.as_bytes().to_vec())
                    }
                }
            }
        };
        // The server waits `timeout` itself; allow it a little longer to answer.
        tokio::time::timeout(timeout + Duration::from_secs(2), work)
            .await
            .unwrap_or_else(|_| Err(Error::Connection { message: "no reply in time".into(), timeout: true, outcome_unknown: true }))
    }

    async fn limit<T>(&self, access: Access, work: impl Future<Output = Result<T>>) -> Result<T> {
        let Some(limit) = self.inner.timeout else {
            return work.await;
        };
        tokio::time::timeout(limit, work).await.unwrap_or_else(|_| {
            Err(Error::Connection {
                message: format!("the server did not answer within {limit:?}"),
                timeout: true,
                outcome_unknown: access == Access::Write,
            })
        })
    }

    /// Iterates over keys, a page at a time. Keys created or deleted meanwhile
    /// may or may not appear, and a key that exists as two types appears twice.
    ///
    /// ```no_run
    /// # async fn example(db: ssdiskdb::Client) -> ssdiskdb::Result<()> {
    /// let mut keys = db.scan_iter(ssdiskdb::ScanKeysOptions::new().matching("user:*"));
    /// while let Some(key) = keys.next().await? {
    ///     println!("{key}");
    /// }
    /// # Ok(())
    /// # }
    /// ```
    pub fn scan_iter(&self, options: ScanKeysOptions) -> KeyIterator {
        KeyIterator { client: self.clone(), options, page: Vec::new().into_iter(), done: false }
    }
}

/// Iterates over keys; see [`Client::scan_iter`].
#[derive(Debug)]
pub struct KeyIterator {
    client: Client,
    options: ScanKeysOptions,
    page: std::vec::IntoIter<String>,
    done: bool,
}

impl KeyIterator {
    /// The next key, or `None` at the end.
    #[allow(clippy::should_implement_trait)]
    pub async fn next(&mut self) -> Result<Option<String>> {
        loop {
            if let Some(key) = self.page.next() {
                return Ok(Some(key));
            }
            if self.done {
                return Ok(None);
            }
            let page = self.client.scan_keys(self.options.clone()).await?;
            self.done = page.cursor == "0";
            self.page = page.keys.into_iter();
            self.options.cursor = Some(page.cursor);
        }
    }
}
