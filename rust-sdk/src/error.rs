use std::fmt;

/// Why a call failed. A missing key is not an error: such calls return `None`.
#[derive(Debug, Clone, PartialEq)]
#[non_exhaustive]
pub enum Error {
    /// The connection URL or an option is not valid.
    Config(String),
    /// The server refused the API key or server ID.
    Authentication(String),
    /// The server refused or failed the operation.
    Operation {
        /// The server's name of the operation, such as `rename`.
        action: String,
        /// 400 for a mistake in the request, 413 for a request over the
        /// server's limits, 500 for everything else.
        status: u16,
        /// The server's explanation.
        message: String,
    },
    /// The server could not be reached, or the connection failed or timed out
    /// during a call.
    Connection {
        /// What happened.
        message: String,
        /// The time limit of the call or of connecting ran out.
        timeout: bool,
        /// A write was (or may have been) sent but no answer arrived: the
        /// server may or may not have applied it. The client never repeats
        /// such a write; decide in your code whether that is safe.
        outcome_unknown: bool,
    },
    /// A value cannot be stored as it is, or does not convert to the type asked for.
    Value(String),
    /// The answer is not what an SSDiskDB server sends.
    Answer(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Config(message) => write!(f, "invalid configuration: {message}"),
            Self::Authentication(message) => write!(f, "authentication failed: {message}"),
            Self::Operation { action, status, message } => write!(f, "{action}: {message} (status {status})"),
            Self::Connection { message, outcome_unknown: true, .. } => {
                write!(f, "connection failed, the write may or may not have been applied: {message}")
            }
            Self::Connection { message, .. } => write!(f, "connection failed: {message}"),
            Self::Value(message) => write!(f, "{message}"),
            Self::Answer(message) => write!(f, "unexpected answer: {message}"),
        }
    }
}

impl std::error::Error for Error {}
