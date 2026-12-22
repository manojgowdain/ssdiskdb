use crate::{Error, Result};
use std::{fmt, time::Duration};

const FORMAT: &str = "ssdiskdb://<api-key>@<host>[:<port>]/<server-id>";

// The server's HTTP and gRPC ports, for ssdiskdb+http(s):// and
// ssdiskdb+grpc:// URLs without one.
const HTTP_PORT: u16 = 8971;
const GRPC_PORT: u16 = 8972;

/// How a [`Client`](crate::Client) talks to the server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum Transport {
    /// gRPC, the default for `ssdiskdb://` URLs; the server's port is 8972.
    Grpc,
    /// The HTTP API without encryption; the server's port is 8971.
    Http,
    /// The HTTP API with TLS.
    Https,
}

/// Options of [`Client::with_options`](crate::Client::with_options).
///
/// ```
/// # use ssdiskdb::{Options, Transport};
/// # use std::time::Duration;
/// let options = Options::new().transport(Transport::Http).timeout(Duration::from_secs(5));
/// ```
#[derive(Clone)]
pub struct Options {
    pub(crate) transport: Option<Transport>,
    pub(crate) api_key: Option<String>,
    pub(crate) server_id: Option<String>,
    pub(crate) timeout: Option<Duration>,
    pub(crate) connect_timeout: Duration,
    pub(crate) root_certificates: Option<Vec<u8>>,
    pub(crate) identity: Option<(Vec<u8>, Vec<u8>)>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            transport: None,
            api_key: None,
            server_id: None,
            timeout: Some(Duration::from_secs(30)),
            connect_timeout: Duration::from_secs(5),
            root_certificates: None,
            identity: None,
        }
    }
}

impl fmt::Debug for Options {
    // Without the API key and the private key.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Options")
            .field("transport", &self.transport)
            .field("server_id", &self.server_id)
            .field("timeout", &self.timeout)
            .field("connect_timeout", &self.connect_timeout)
            .finish_non_exhaustive()
    }
}

impl Options {
    /// The defaults: gRPC, 30 seconds per call, 5 seconds to connect.
    pub fn new() -> Self {
        Self::default()
    }

    /// Selects the transport of an `ssdiskdb://` URL.
    pub fn transport(mut self, transport: Transport) -> Self {
        self.transport = Some(transport);
        self
    }

    /// The API key, replacing the one in the URL.
    pub fn api_key(mut self, key: impl Into<String>) -> Self {
        self.api_key = Some(key.into());
        self
    }

    /// The server ID, replacing the one in the URL.
    pub fn server_id(mut self, id: impl Into<String>) -> Self {
        self.server_id = Some(id.into());
        self
    }

    /// The time limit of each call; `None` for no limit.
    pub fn timeout(mut self, limit: impl Into<Option<Duration>>) -> Self {
        self.timeout = limit.into();
        self
    }

    /// The time limit of opening a connection.
    pub fn connect_timeout(mut self, limit: Duration) -> Self {
        self.connect_timeout = limit;
        self
    }

    /// PEM certificates to trust instead of the system's, for a private
    /// certificate authority.
    pub fn root_certificates(mut self, pem: impl Into<Vec<u8>>) -> Self {
        self.root_certificates = Some(pem.into());
        self
    }

    /// A client certificate: its PEM chain and PEM private key.
    pub fn identity(mut self, certificate: impl Into<Vec<u8>>, private_key: impl Into<Vec<u8>>) -> Self {
        self.identity = Some((certificate.into(), private_key.into()));
        self
    }
}

/// Where requests go and how they identify themselves.
#[derive(Clone, PartialEq)]
#[cfg_attr(test, derive(Debug))]
pub(crate) struct Target {
    pub transport: Transport,
    pub secure: bool,
    /// `host:port`, with brackets around an IPv6 address.
    pub authority: String,
    /// The path behind a proxy, without a trailing slash (HTTP only).
    pub path: String,
    pub api_key: String,
    pub server_id: String,
}

fn invalid<T>(message: impl Into<String>) -> Result<T> {
    Err(Error::Config(message.into()))
}

fn malformed<T>() -> Result<T> {
    // The URL is not repeated in the message because it may hold the API key.
    invalid(format!("invalid connection URL; expected {FORMAT}"))
}

/// Reads a connection URL by the rules of every 1.0 SDK. Nothing is
/// percent-decoded: a server ID may be an IPv6 address with a zone.
pub(crate) fn parse(url: &str, options: &Options) -> Result<Target> {
    let Some((scheme, rest)) = url.split_once("://") else {
        return malformed();
    };
    if scheme.ends_with("+encry") || url.contains("?key=") || url.contains("&key=") {
        return invalid(format!("client-side encryption was removed from SSDiskDB; use {FORMAT}, and TLS for data in transit"));
    }
    let named = match scheme {
        "ssdiskdb" => None,
        "ssdiskdb+grpc" => Some(Transport::Grpc),
        "ssdiskdb+http" | "http" => Some(Transport::Http),
        "ssdiskdb+https" | "https" => Some(Transport::Https),
        _ => return malformed(),
    };
    let is_uri = scheme.starts_with("ssdiskdb");
    if let (Some(wanted), Some(named)) = (options.transport, named)
        && wanted != named
    {
        return invalid(format!("transport {wanted:?} disagrees with {scheme}://; use ssdiskdb:// with the transport option"));
    }
    let transport = options.transport.or(named).unwrap_or(Transport::Grpc);

    let (mut api_key, mut server_id) = (options.api_key.clone(), options.server_id.clone());
    let (authority, path, tls) = if is_uri {
        let Some((key, location)) = rest.split_once('@') else {
            return malformed();
        };
        let (location, query) = location.split_once('?').unwrap_or((location, ""));
        let Some((authority, id)) = location.split_once('/') else {
            return malformed();
        };
        if key.is_empty() || authority.is_empty() || id.is_empty() || id.contains(['/', '#']) || query.contains('#') {
            return malformed();
        }
        api_key.get_or_insert_with(|| key.into());
        server_id.get_or_insert_with(|| id.into());
        (authority, "", tls_option(query)?)
    } else {
        if rest.contains(['@', '?', '#']) {
            return malformed();
        }
        let at = rest.find('/').unwrap_or(rest.len());
        (&rest[..at], rest[at..].trim_end_matches('/'), None)
    };
    let Some(api_key) = api_key else {
        return invalid("an http:// or https:// URL needs the api_key option");
    };
    let server_id = server_id.unwrap_or_else(|| "Local".into());
    if [&api_key, &server_id].iter().any(|text| text.is_empty() || !text.bytes().all(|b| (0x20..0x7f).contains(&b))) {
        return invalid("the API key and server ID must be printable ASCII");
    }

    let Some((host, port)) = host_and_port(authority) else {
        return invalid(format!("invalid host in connection URL; expected {FORMAT}"));
    };
    let (secure, port) = match transport {
        Transport::Http | Transport::Https => {
            if tls.is_some() {
                return invalid("tls is set by the transport: use Transport::Https or Transport::Http");
            }
            let secure = transport == Transport::Https;
            // ssdiskdb+https:// keeps its 0.x default port; elsewhere a
            // missing port means what it means on the web.
            let default = if is_uri && named.is_some() {
                HTTP_PORT
            } else if secure {
                443
            } else {
                80
            };
            (secure, port.unwrap_or(default))
        }
        Transport::Grpc if named.is_some() => (tls.unwrap_or(false), port.unwrap_or(GRPC_PORT)),
        Transport::Grpc => {
            // No port is a public TLS endpoint, a port on this computer is plaintext.
            (tls.unwrap_or(port.is_none() || !is_loopback(host)), port.unwrap_or(443))
        }
    };
    Ok(Target { transport, secure, authority: format!("{host}:{port}"), path: path.into(), api_key, server_id })
}

fn host_and_port(authority: &str) -> Option<(&str, Option<u16>)> {
    let (host, port) = match authority.strip_prefix('[') {
        Some(inner) => {
            let end = inner.find(']')?;
            inner[..end].parse::<std::net::Ipv6Addr>().ok()?;
            let rest = &inner[end + 1..];
            (&authority[..end + 2], if rest.is_empty() { None } else { Some(rest.strip_prefix(':')?) })
        }
        None => match authority.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        },
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
    if !host.starts_with('[') && (host.is_empty() || !host.chars().all(plain)) {
        return None;
    }
    match port {
        None => Some((host, None)),
        Some(text) if text.bytes().all(|b| b.is_ascii_digit()) => match text.parse() {
            Ok(port) if port > 0 => Some((host, Some(port))),
            _ => None,
        },
        Some(_) => None,
    }
}

fn is_loopback(host: &str) -> bool {
    host == "localhost" || host == "[::1]" || host.parse::<std::net::Ipv4Addr>().is_ok_and(|ip| ip.is_loopback())
}

fn tls_option(query: &str) -> Result<Option<bool>> {
    let mut tls = None;
    for option in query.split('&').filter(|option| !option.is_empty()) {
        let (name, value) = option.split_once('=').unwrap_or((option, ""));
        if name != "tls" {
            return invalid(format!("unknown option {name:?} in the connection URL (the only option is tls)"));
        }
        tls = Some(match value {
            "true" | "1" => true,
            "false" | "0" => false,
            _ => return invalid("tls must be true or false"),
        });
    }
    Ok(tls)
}
