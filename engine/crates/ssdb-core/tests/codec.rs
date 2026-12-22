//! `codec.rs` against Node 0.5: every record of the 0.5 corpus decodes to the same expiry,
//! payload and version as `legacy/node-0.x/core/codec.ts` gives (`tests/golden/codec.json`, written by
//! `tests/golden/make-codec.cjs`), and encoding gives the same bytes.

use serde_json::Value;
use ssdb_core::codec::{decode_record, encode_record, is_legacy_record};

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn golden() -> Value {
    serde_json::from_str(include_str!("golden/codec.json")).unwrap()
}

fn check_decode(raw: &[u8], want: &Value, what: &str) {
    let d = decode_record(raw);
    assert_eq!(
        hex(d.payload),
        want["payload"].as_str().unwrap(),
        "{what}: payload"
    );
    assert_eq!(d.expires_at, want["expiresAt"].as_u64(), "{what}: expiry");
    assert_eq!(
        u64::from(d.version),
        want["version"].as_u64().unwrap(),
        "{what}: version"
    );
    assert_eq!(
        is_legacy_record(raw),
        want["legacy"].as_bool().unwrap(),
        "{what}: legacy"
    );
}

#[test]
fn corpus_records_decode_like_node() {
    let g = golden();
    let corpus = g["corpus"].as_array().unwrap();
    assert!(corpus.len() >= 100, "fewer than 100 corpus records");
    // The raw values come from the corpus dumps themselves, not from the golden file.
    let mut checked = 0;
    for name in ["v0.5-basic", "v0.5-full"] {
        let path = format!(
            "{}/../../../conformance/corpus/{name}.dump",
            env!("CARGO_MANIFEST_DIR")
        );
        let dump = std::fs::read_to_string(path).unwrap();
        let want: Vec<&Value> = corpus.iter().filter(|e| e["corpus"] == name).collect();
        let lines: Vec<&str> = dump.lines().filter(|l| !l.is_empty()).collect();
        assert_eq!(lines.len(), want.len(), "{name}: record count");
        for (line, want) in lines.iter().zip(want) {
            let (key, value) = line.split_once('\t').unwrap();
            assert_eq!(key, want["key"].as_str().unwrap());
            check_decode(&unhex(value), want, &format!("{name} {key}"));
            checked += 1;
        }
    }
    assert_eq!(checked, corpus.len());
}

#[test]
fn odd_records_decode_like_node() {
    for case in golden()["decode"].as_array().unwrap() {
        let raw = case["raw"].as_str().unwrap();
        check_decode(&unhex(raw), case, raw);
    }
}

#[test]
fn encoding_matches_node() {
    for case in golden()["encode"].as_array().unwrap() {
        let payload = unhex(case["payload"].as_str().unwrap());
        // 0.5 floors a fractional expiry; Rust takes whole milliseconds.
        let exp = case["expiresAt"].as_f64().map(|f| f.floor() as u64);
        assert_eq!(
            hex(&encode_record(&payload, exp)),
            case["out"].as_str().unwrap(),
            "{case}"
        );
    }
}
