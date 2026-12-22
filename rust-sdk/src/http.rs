//! The HTTP API (`POST /api/rpc`), over HTTP or HTTPS.
use crate::{Error, Options, Result, client::Access, config::Target};
use http::{Method, Request, StatusCode};
use http_body_util::{BodyExt, Full};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioTimer},
};
use rustls::{ClientConfig, RootCertStore, crypto::ring};
use rustls_pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use serde_json::Value as Json;
use std::{sync::Arc, time::Duration};
use tonic::codegen::Bytes;

/// A 0.x server (Node.js) closes a connection after 5 idle seconds. Dropping it
/// earlier on this side avoids writing to a connection that is being closed.
const IDLE_TIMEOUT: Duration = Duration::from_secs(4);

pub(crate) struct Http {
    client: Client<HttpsConnector<HttpConnector>, Full<Bytes>>,
    base: String,
    target: Target,
}

impl Http {
    pub fn new(target: Target, options: &Options) -> Result<Self> {
        let mut connector = HttpConnector::new();
        connector.enforce_http(false);
        connector.set_nodelay(true);
        connector.set_connect_timeout(Some(options.connect_timeout));
        let connector =
            HttpsConnectorBuilder::new().with_tls_config(tls(&target, options)?).https_or_http().enable_http1().wrap_connector(connector);
        let scheme = if target.secure { "https" } else { "http" };
        Ok(Self {
            client: Client::builder(TokioExecutor::new())
                .pool_timer(TokioTimer::new())
                .pool_idle_timeout(IDLE_TIMEOUT)
                // Repeating a call is decided below, not by the HTTP library.
                .retry_canceled_requests(false)
                .build(connector),
            base: format!("{scheme}://{}{}", target.authority, target.path),
            target,
        })
    }

    /// Returns the server's version, empty from a server before 1.0.
    pub async fn handshake(&self) -> Result<String> {
        let answer = self.send(Access::Read, "handshake", Method::GET, "/api/handshake", Bytes::new()).await?;
        Ok(answer.get("server_version").and_then(Json::as_str).unwrap_or_default().into())
    }

    pub async fn heartbeat(&self) -> Result<()> {
        let body = serde_json::json!({ "serverId": self.target.server_id }).to_string();
        self.send(Access::Read, "heartbeat", Method::POST, "/api/heartbeat", body.into()).await.map(drop)
    }

    pub async fn call(&self, access: Access, action: &str, args_json: String) -> Result<Json> {
        let body = format!(r#"{{"action":{},"args":{args_json},"wire":2}}"#, Json::from(action));
        let mut answer = self.send(access, action, Method::POST, "/api/rpc", body.into()).await?;
        answer.get_mut("result").map(Json::take).ok_or_else(foreign)
    }

    /// `POST /v1/<name>` with a JSON body (publish, request).
    pub async fn post(&self, name: &str, body: Json) -> Result<Json> {
        self.send(Access::Write, name, Method::POST, &format!("/v1/{name}"), body.to_string().into()).await
    }

    async fn send(&self, access: Access, action: &str, method: Method, path: &str, body: Bytes) -> Result<Json> {
        let mut answer = self.exchange(method.clone(), path, body.clone()).await;
        if let Err(failure) = &answer
            && failure.sent
            && access == Access::Read
        {
            // The server may have closed the reused connection. Only a read may
            // be repeated: a write could have been applied already.
            answer = self.exchange(method, path, body).await;
        }
        let unknown = access == Access::Write;
        let connection = |message, outcome_unknown| Error::Connection { message, timeout: false, outcome_unknown };
        let (status, body) = answer.map_err(|failure| connection(failure.message, failure.sent && unknown))?;
        if status == StatusCode::OK {
            return serde_json::from_slice(&body).ok().filter(Json::is_object).ok_or_else(foreign);
        }
        let message = String::from_utf8_lossy(&body).trim().replace(&self.target.api_key, "<redacted>");
        Err(match status.as_u16() {
            403 => Error::Authentication(message),
            // SSDiskDB does not use these: a proxy lost the server.
            502..=504 => connection(format!("a proxy answered with HTTP status {status}"), unknown),
            status => {
                let message = message.strip_prefix("RPC Error: ").unwrap_or(&message).into();
                Error::Operation { action: action.into(), status, message }
            }
        })
    }

    async fn exchange(&self, method: Method, path: &str, body: Bytes) -> std::result::Result<(StatusCode, Bytes), Failure> {
        let request = Request::builder()
            .method(method)
            .uri(format!("{}{path}", self.base))
            .header("x-api-key", &self.target.api_key)
            .header("x-server-id", &self.target.server_id)
            .header("content-type", "application/json")
            .body(Full::new(body))
            .map_err(|e| Failure { message: e.to_string(), sent: false })?;
        let response = self.client.request(request).await.map_err(|e| Failure {
            message: match std::error::Error::source(&e) {
                Some(cause) => format!("{e}: {cause}"),
                None => e.to_string(),
            },
            sent: !e.is_connect(),
        })?;
        let status = response.status();
        let body = response.into_body().collect().await.map_err(|e| Failure { message: e.to_string(), sent: true })?;
        Ok((status, body.to_bytes()))
    }
}

struct Failure {
    message: String,
    /// The request may have reached the server.
    sent: bool,
}

fn foreign() -> Error {
    Error::Answer("this is not an SSDiskDB server; check the host and the HTTP port".into())
}

// The crypto library has to be the one tonic uses, so that only one is built in.
#[allow(deprecated)]
fn tls(target: &Target, options: &Options) -> Result<ClientConfig> {
    let invalid = |e: &dyn std::fmt::Display| Error::Config(format!("invalid certificate: {e}"));
    let mut roots = RootCertStore::empty();
    let builder = ClientConfig::builder_with_provider(Arc::new(ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| invalid(&e))?;
    let builder = match &options.root_certificates {
        Some(pem) => {
            for certificate in CertificateDer::pem_slice_iter(pem) {
                roots.add(certificate.map_err(|e| invalid(&e))?).map_err(|e| invalid(&e))?;
            }
            builder.with_root_certificates(roots)
        }
        None if target.secure => {
            use hyper_rustls::ConfigBuilderExt;
            builder.with_native_roots().map_err(|e| Error::Config(format!("cannot read the system's certificates: {e}")))?
        }
        None => builder.with_root_certificates(roots),
    };
    match &options.identity {
        Some((certificate, key)) => {
            let chain = CertificateDer::pem_slice_iter(certificate).collect::<std::result::Result<_, _>>().map_err(|e| invalid(&e))?;
            let key = PrivateKeyDer::from_pem_slice(key).map_err(|e| invalid(&e))?;
            builder.with_client_auth_cert(chain, key).map_err(|e| invalid(&e))
        }
        None => Ok(builder.with_no_client_auth()),
    }
}
