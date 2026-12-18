//! JSON document path and storage compatibility with Node 0.5.
mod common;
#[tokio::test]
async fn json_documents_match_node() {
    common::run_golden(include_str!("golden/core-json-docs.json")).await;
}
