//! The storage layer: a `Storage` trait with a LevelDB implementation and an in-memory one for tests.
//!
//! [`leveldb`] is the safe wrapper over the LevelDB C API; the `Storage` trait comes in step 4.7.

pub mod leveldb;

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(super::VERSION, "1.0.0-dev");
    }
}
