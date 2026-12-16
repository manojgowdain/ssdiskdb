//! `value.rs` against Node 0.5 (`tests/golden/value.json`, written by
//! `tests/golden/make-value.cjs`): every data payload of the 0.5 corpus decodes to the value
//! Node reads (compared through the wire form) and encodes back to the same bytes; odd
//! payloads and wire tags behave the same.

use ssdb_core::js_json::{self, JsValue};
use ssdb_core::value::{Value, decode_payload, encode_payload};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn get<'a>(v: &'a JsValue, key: &str) -> Option<&'a JsValue> {
    match v {
        JsValue::Object(o) => o.get(key),
        _ => None,
    }
}

fn text<'a>(v: &'a JsValue, key: &str) -> Option<&'a str> {
    match get(v, key) {
        Some(JsValue::String(s)) => Some(s),
        _ => None,
    }
}

fn cases(section: &str) -> Vec<JsValue> {
    let golden = js_json::parse(include_str!("golden/value.json")).unwrap();
    match get(&golden, section) {
        Some(JsValue::Array(a)) => a.clone(),
        _ => panic!("no section {section}"),
    }
}

/// Decodes a payload and checks the wire form, the re-encoded bytes or the error.
fn check_payload(case: &JsValue) -> Result<(), String> {
    let payload = unhex(text(case, "payload").unwrap());
    let label = text(case, "key").unwrap_or(text(case, "payload").unwrap());
    match (decode_payload(&payload), text(case, "error")) {
        (Err(_), Some(_)) => Ok(()),
        (Err(e), None) => Err(format!("{label}: Rust refused: {e}")),
        (Ok(v), Some(err)) => Err(format!("{label}: Node threw {err}, Rust read {v:?}")),
        (Ok(v), None) => {
            let wire = js_json::stringify(&v.to_wire());
            let encoded = hex(&encode_payload(&v));
            if Some(wire.as_str()) != text(case, "wire") {
                Err(format!(
                    "{label}: wire Node {:?} Rust {wire}",
                    text(case, "wire")
                ))
            } else if Some(encoded.as_str()) != text(case, "encoded") {
                Err(format!(
                    "{label}: encoded Node {:?} Rust {encoded}",
                    text(case, "encoded")
                ))
            } else {
                Ok(())
            }
        }
    }
}

#[test]
fn corpus_payloads_round_trip_like_node() {
    let payloads = cases("payloads");
    assert!(payloads.len() > 250, "{} payloads", payloads.len());
    let failures: Vec<String> = payloads
        .iter()
        .filter_map(|c| check_payload(c).err())
        .collect();
    assert!(
        failures.is_empty(),
        "{} differ:\n{}",
        failures.len(),
        failures.join("\n")
    );
    // Every non-legacy payload comes back byte for byte.
    let mut same = 0;
    for c in &payloads {
        let p = text(c, "payload").unwrap();
        if (p.starts_with("00") || p.starts_with("01")) && text(c, "encoded") == Some(p) {
            same += 1;
        }
    }
    assert!(same > 200, "only {same} payloads round-trip unchanged");
}

#[test]
fn odd_payloads_like_node() {
    let failures: Vec<String> = cases("odd")
        .iter()
        .filter_map(|c| check_payload(c).err())
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn wire_tags_like_node() {
    for case in cases("wire") {
        let input = text(&case, "in").unwrap();
        let v = Value::from_wire(js_json::parse(input).unwrap());
        assert_eq!(
            hex(&encode_payload(&v)),
            text(&case, "payload").unwrap(),
            "payload of {input}"
        );
        if let Some(stored) = text(&case, "stored") {
            assert_eq!(v.to_storage_json(), stored, "stored JSON of {input}");
        }
        assert_eq!(
            Some(js_json::stringify(&v.to_wire()).as_str()),
            text(&case, "wire"),
            "wire of {input}"
        );
    }
}
