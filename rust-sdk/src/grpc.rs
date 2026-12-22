//! gRPC: one HTTP/2 connection shared by every call and clone. It is opened by
//! the first call and opened again when it breaks.
use crate::{
    Error, Options, Result,
    client::Access,
    config::Target,
    pb::{CallRequest, HandshakeRequest, PublishRequest, ss_disk_db_client::SsDiskDbClient},
};
use std::time::Duration;
use tonic::{
    Code, Request, Status,
    metadata::{Ascii, MetadataValue},
    transport::{Certificate, Channel, ClientTlsConfig, Endpoint, Identity},
};

/// What the server accepts, and more than gRPC's default of 4 MiB for answers.
const MAX_MESSAGE_BYTES: usize = 16 << 20;

pub(crate) struct Grpc {
    stub: SsDiskDbClient<Channel>,
    authorization: MetadataValue<Ascii>,
    server_id: MetadataValue<Ascii>,
    target: Target,
}

impl Grpc {
    pub fn new(target: Target, options: &Options) -> Result<Self> {
        let invalid = |e: &dyn std::fmt::Display| Error::Config(format!("{e}"));
        let scheme = if target.secure { "https" } else { "http" };
        let mut endpoint = Endpoint::from_shared(format!("{scheme}://{}", target.authority))
            .map_err(|_| Error::Config("invalid host in connection URL".into()))?
            .connect_timeout(options.connect_timeout)
            .http2_keep_alive_interval(Duration::from_secs(60))
            .keep_alive_timeout(Duration::from_secs(20))
            .tcp_nodelay(true);
        if target.secure {
            let mut tls = ClientTlsConfig::new();
            tls = match &options.root_certificates {
                Some(pem) => tls.ca_certificate(Certificate::from_pem(pem)),
                None => tls.with_native_roots(),
            };
            if let Some((certificate, key)) = &options.identity {
                tls = tls.identity(Identity::from_pem(certificate, key));
            }
            endpoint = endpoint.tls_config(tls).map_err(|e| invalid(&e))?;
        }
        let ascii = |text: String| {
            MetadataValue::try_from(text).map_err(|_| Error::Config("the API key and server ID must be printable ASCII".into()))
        };
        Ok(Self {
            stub: SsDiskDbClient::new(endpoint.connect_lazy())
                .max_decoding_message_size(MAX_MESSAGE_BYTES)
                .max_encoding_message_size(MAX_MESSAGE_BYTES),
            authorization: ascii(format!("Bearer {}", target.api_key))?,
            server_id: ascii(target.server_id.clone())?,
            target,
        })
    }

    fn request<T>(&self, message: T) -> Request<T> {
        let mut request = Request::new(message);
        let metadata = request.metadata_mut();
        metadata.insert("authorization", self.authorization.clone());
        metadata.insert("x-ssdiskdb-server-id", self.server_id.clone());
        request
    }

    /// Returns the server's version, empty from a server before 1.0.
    pub async fn handshake(&self) -> Result<String> {
        let message = HandshakeRequest { server_id: self.target.server_id.clone() };
        let answer = match self.stub.clone().handshake(self.request(message.clone())).await {
            // A handshake changes nothing, so it may be repeated like a read.
            Err(status) if lost(&status) && !never_sent(&status) => self.stub.clone().handshake(self.request(message)).await,
            answer => answer,
        };
        let answer = answer.map_err(|status| self.error(&status, Access::Read, "handshake"))?.into_inner();
        if !answer.accepted {
            return Err(Error::Authentication("the server rejected the handshake".into()));
        }
        Ok(answer.server_version)
    }

    /// Runs one operation of the catalog through the Call RPC.
    pub async fn call(&self, access: Access, action: &str, args_json: String) -> Result<String> {
        let message = CallRequest { method: action.into(), args_json };
        let again = (access == Access::Read).then(|| message.clone());
        let answer = match (self.stub.clone().call(self.request(message)).await, again) {
            // Only a read may be repeated: a write could have been applied already.
            (Err(status), Some(message)) if lost(&status) && !never_sent(&status) => self.stub.clone().call(self.request(message)).await,
            (answer, _) => answer,
        };
        Ok(answer.map_err(|status| self.error(&status, access, action))?.into_inner().result_json)
    }

    /// Publishes on a subject; returns how many subscribers received it.
    pub async fn publish(&self, subject: &str, payload: Vec<u8>) -> Result<u64> {
        let message = PublishRequest { subject: subject.into(), payload, reply_to: String::new(), timeout_ms: 0 };
        let answer = self.stub.clone().publish(self.request(message)).await;
        Ok(answer.map_err(|status| self.error(&status, Access::Write, "publish"))?.into_inner().receivers)
    }

    /// Sends a request and waits for one reply.
    pub async fn request_reply(&self, subject: &str, payload: Vec<u8>, timeout_ms: u32) -> Result<Vec<u8>> {
        let message = PublishRequest { subject: subject.into(), payload, reply_to: String::new(), timeout_ms };
        let answer = self.stub.clone().request(self.request(message)).await;
        Ok(answer.map_err(|status| self.error(&status, Access::Write, "request"))?.into_inner().payload)
    }

    fn error(&self, status: &Status, access: Access, action: &str) -> Error {
        let message = status.message().replace(&self.target.api_key, "<redacted>");
        if status.code() == Code::Unimplemented && message.contains("HTTP status code") {
            return Error::Connection {
                message: format!(
                    "{} does not answer with gRPC; ssdiskdb:// URLs use the gRPC port (8972 by default), \
                     and Transport::Http uses the HTTP port: {message}",
                    self.target.authority
                ),
                timeout: false,
                outcome_unknown: false,
            };
        }
        let operation = |status| Error::Operation { action: action.into(), status, message: message.clone() };
        match status.code() {
            Code::Unauthenticated | Code::PermissionDenied => Error::Authentication(message),
            Code::InvalidArgument => operation(400),
            Code::ResourceExhausted | Code::OutOfRange => operation(413),
            Code::Internal if !broken(status) => operation(500),
            Code::FailedPrecondition | Code::Unimplemented => operation(500),
            _ => {
                let not_sent = never_sent(status);
                Error::Connection {
                    message: if not_sent { format!("cannot connect to {}: {}", self.target.authority, causes(status)) } else { message },
                    timeout: status.code() == Code::DeadlineExceeded,
                    outcome_unknown: access == Access::Write && !not_sent,
                }
            }
        }
    }
}

/// The connection failed, or the server said that it is going away.
fn lost(status: &Status) -> bool {
    matches!(status.code(), Code::Unavailable | Code::Unknown | Code::Cancelled) || broken(status)
}

/// An error of the connection rather than an answer of the server.
fn broken(status: &Status) -> bool {
    std::error::Error::source(status).is_some()
}

/// The connection could not be opened, so the request never left.
fn never_sent(status: &Status) -> bool {
    chain(status).any(|cause| cause.is::<tonic::ConnectError>())
}

fn chain(status: &Status) -> impl Iterator<Item = &(dyn std::error::Error + 'static)> {
    std::iter::successors(std::error::Error::source(status), |cause| cause.source())
}

fn causes(status: &Status) -> String {
    chain(status).last().map_or_else(|| status.message().to_string(), ToString::to_string)
}
