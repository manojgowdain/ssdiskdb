//! SSDiskDB's data model: key layout, value codec, data types, TTL, cache, atomic writes, backups and metrics.
//!
//! Ported module by module from `node-sdk/core/` in phase 5 (see `project-phases/`):
//! [`keys`] is the storage key layout, [`codec`] the record envelope, [`js_json`] JSON as
//! JavaScript reads and writes it, [`value`] stored values and their wire form, [`locks`]
//! per-key async locks, [`core`] the data model (`Core`), [`multi`] its multi-key writes,
//! [`hash`] its hashes, [`zset`] its sorted sets, and [`scan`] its scans and key pages.

pub mod codec;
pub mod core;
pub mod hash;
pub mod js_json;
pub mod keys;
pub mod locks;
pub mod multi;
pub mod scan;
pub mod value;
pub mod zset;

/// The version of this crate, the same for every crate of the engine.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(test)]
mod tests {
    #[test]
    fn version_is_the_workspace_version() {
        assert_eq!(super::VERSION, "1.0.0-dev");
    }
}
