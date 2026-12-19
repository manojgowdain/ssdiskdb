//! Transport wire encoding shared by HTTP and gRPC.
use ssdb_core::{js_json, value::Value};

/// Parse JSON and interpret SSDiskDB's wire tags, including nested buffers.
pub fn decode(text: &str) -> Result<Value, js_json::ParseError> {
    Ok(Value::from_wire(js_json::parse(text)?))
}
/// Encode a result including undefined, binary values and reserved object keys.
pub fn encode(value: &Value) -> String {
    js_json::stringify(&value.to_wire())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn node_wire_golden() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../ssdb-core/tests/golden/value.json")).unwrap();
        let rows = fixture["wire"].as_array().unwrap();
        assert!(!rows.is_empty());
        for row in rows {
            let input = row["in"].as_str().unwrap();
            let output = row["wire"].as_str().unwrap();
            assert_eq!(encode(&decode(input).unwrap()), output);
        }
    }
}
