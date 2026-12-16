//! FFI bindings to Google LevelDB 1.23, built from source with Snappy compression (see
//! `build.rs`). Only raw `extern "C"` declarations from `leveldb/c.h` live here; the safe
//! wrapper comes in later steps of Phase 4.

use std::os::raw::c_int;

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

unsafe extern "C" {
    /// Major version of the linked LevelDB (`leveldb/c.h`).
    pub fn leveldb_major_version() -> c_int;
    /// Minor version of the linked LevelDB (`leveldb/c.h`).
    pub fn leveldb_minor_version() -> c_int;
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(super::VERSION, "1.0.0-dev");
    }

    #[test]
    fn links_leveldb_1_23() {
        // SAFETY: both functions take no arguments and only return constants.
        let (major, minor) = unsafe {
            (
                super::leveldb_major_version(),
                super::leveldb_minor_version(),
            )
        };
        assert_eq!((major, minor), (1, 23));
    }
}
