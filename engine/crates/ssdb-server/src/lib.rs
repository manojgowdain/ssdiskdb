//! The SSDiskDB server: HTTP (REST and RPC), gRPC, the Redis protocol, the admin API and authentication.
//!
//! Empty until its phase of the 1.0.0 build (see `project-phases/`).

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(super::VERSION, "1.0.0-dev");
    }
}
