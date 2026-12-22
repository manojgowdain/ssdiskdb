//! The 1.0 operations added next to the 95 frozen ones (`catalog.json`):
//! streams (12.4), job queues (12.5) and locks (12.6). One place for the catalog, the
//! dashboard, `GET /v1` and the three call paths (RPC, REST, gRPC).
use ssdb_core::{
    core::{Core, Result},
    value::Value,
};
use ssdb_storage::Storage;

/// Every added operation: (name, read-only, category).
pub fn operations() -> impl Iterator<Item = (&'static str, bool, &'static str)> {
    let streams = crate::streams_api::OPERATIONS
        .iter()
        .map(|(n, r)| (*n, *r, "Streams"));
    let queues = crate::queues_api::OPERATIONS
        .iter()
        .map(|(n, r)| (*n, *r, "Queues"));
    let locks = crate::locks_api::OPERATIONS
        .iter()
        .map(|(n, r)| (*n, *r, "Locks"));
    streams.chain(queues).chain(locks)
}

/// The category of an added operation, or `None` for a frozen one.
pub fn category(name: &str) -> Option<&'static str> {
    operations().find(|(n, _, _)| *n == name).map(|(_, _, c)| c)
}

/// Example arguments, as JSON.
pub fn example(name: &str) -> &'static str {
    match category(name) {
        Some("Queues") => crate::queues_api::example(name),
        Some("Locks") => crate::locks_api::example(name),
        _ => crate::streams_api::example(name),
    }
}

/// Run an added operation; `prefix` is the caller's namespace prefix.
pub async fn call<S: Storage>(
    core: &Core<S>,
    prefix: &str,
    name: &str,
    args: &[Value],
) -> Result<Value> {
    match category(name) {
        Some("Queues") => crate::queues_api::call(core, prefix, name, args).await,
        Some("Locks") => crate::locks_api::call(core, prefix, name, args).await,
        _ => crate::streams_api::call(core, prefix, name, args).await,
    }
}
