//! `js_json.rs` against Node: every case of `tests/golden/json.jsonl` (written by
//! `tests/golden/make-json.cjs`) gives Node's bytes: `String(number)` for 4,000 doubles and
//! `JSON.stringify(JSON.parse(text))` for 6,500 texts.

use ssdb_core::js_json::{self, JsValue};

fn field<'a>(line: &'a JsValue, key: &str) -> Option<&'a str> {
    match line {
        JsValue::Object(o) => match o.get(key) {
            Some(JsValue::String(s)) => Some(s),
            _ => None,
        },
        _ => None,
    }
}

#[test]
fn json_matches_node_byte_for_byte() {
    let text = include_str!("golden/json.jsonl");
    let (mut numbers, mut texts) = (0, 0);
    let mut failures = Vec::new();
    for (no, line) in text.lines().filter(|l| !l.is_empty()).enumerate() {
        // The golden file itself is read with the parser under test.
        let case = js_json::parse(line).unwrap_or_else(|e| panic!("line {}: {e}", no + 1));
        let want = field(&case, "out").unwrap();
        let got = if let Some(bits) = field(&case, "bits") {
            numbers += 1;
            js_json::number_to_string(f64::from_bits(u64::from_str_radix(bits, 16).unwrap()))
        } else {
            texts += 1;
            let input = field(&case, "in").unwrap();
            match js_json::parse(input) {
                Ok(v) => js_json::stringify(&v),
                Err(e) => format!("error: {e}"),
            }
        };
        if got != want {
            failures.push(format!("line {}: Node {want} Rust {got}", no + 1));
        }
    }
    assert!(
        numbers >= 4000 && numbers + texts >= 10_000,
        "{numbers} numbers, {texts} texts"
    );
    assert!(
        failures.is_empty(),
        "{} differ:\n{}",
        failures.len(),
        failures[..failures.len().min(20)].join("\n")
    );
}
