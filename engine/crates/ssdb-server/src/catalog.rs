//! Operation metadata generated from the public OpenAPI inventory and Node catalog.
use serde::Deserialize;
use std::sync::OnceLock;

/// Public data operation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataOperation {
    /// Method name.
    pub name: String,
    /// Whether the operation only reads.
    pub read_only: bool,
    /// Whether an administrator must explicitly confirm the operation.
    pub requires_confirmation: bool,
    /// Whether dashboard access requires an administrator.
    pub admin_only: bool,
}
/// Private administrative operation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminOperation {
    /// Method name.
    pub name: String,
    /// Whether explicit confirmation is required.
    pub requires_confirmation: bool,
}
/// Frozen operation inventory.
#[derive(Deserialize)]
pub struct Catalog {
    /// Public data operations.
    pub data: Vec<DataOperation>,
    /// Private administrative operations.
    pub admin: Vec<AdminOperation>,
}
/// Load the generated inventory once.
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../catalog.json")).expect("generated catalog")
    })
}

/// The 1.0 operations added next to the frozen inventory (`streams_api`).
fn added() -> &'static [DataOperation] {
    static ADDED: OnceLock<Vec<DataOperation>> = OnceLock::new();
    ADDED.get_or_init(|| {
        crate::streams_api::OPERATIONS
            .iter()
            .map(|(name, read_only)| DataOperation {
                name: (*name).into(),
                read_only: *read_only,
                requires_confirmation: false,
                admin_only: false,
            })
            .collect()
    })
}
/// Every public data operation: the 95 frozen ones, then the 1.0 additions.
pub fn data_operations() -> impl Iterator<Item = &'static DataOperation> {
    catalog().data.iter().chain(added())
}
/// Find a public data operation by name.
pub fn find_data(name: &str) -> Option<&'static DataOperation> {
    data_operations().find(|op| op.name == name)
}
