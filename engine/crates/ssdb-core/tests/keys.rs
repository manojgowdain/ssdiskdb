//! `keys.rs` against Node 0.5: every case of `tests/golden/keys.json` (written by
//! `tests/golden/make-keys.cjs` from `legacy/node-0.x/core/keys.ts`) gives the same result in Rust.

use serde_json::{Value, json};
use ssdb_core::keys::{self, Kind, RawKind};

fn s(v: &Value) -> &str {
    v.as_str()
        .unwrap_or_else(|| panic!("expected a string, got {v}"))
}

fn opt(v: &Value) -> Option<&str> {
    v.as_str()
}

fn kind(v: &Value) -> Kind {
    match s(v) {
        "string" => Kind::String,
        "hash" => Kind::Hash,
        "zset" => Kind::Zset,
        other => panic!("unknown kind {other}"),
    }
}

/// A score as the generator wrote it: JavaScript's `String(number)`.
fn score(v: &Value) -> f64 {
    match s(v) {
        "-0" => -0.0,
        "Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        "NaN" => f64::NAN,
        n => n.parse().unwrap(),
    }
}

/// `String(number)` in JavaScript, for the numbers the golden file holds.
fn js_number(n: f64) -> String {
    if n.is_nan() {
        "NaN".into()
    } else if n.is_infinite() {
        if n > 0.0 {
            "Infinity".into()
        } else {
            "-Infinity".into()
        }
    } else if n == 0.0 {
        if n.is_sign_negative() {
            "-0".into()
        } else {
            "0".into()
        }
    } else {
        // Rust's shortest round-trip digits equal ECMAScript's; only the exponent form differs.
        let plain = format!("{n}");
        let exp = format!("{n:e}");
        let abs = n.abs();
        if (1e-7..1e21).contains(&abs) {
            plain
        } else {
            let (mantissa, e) = exp.split_once('e').unwrap();
            let e: i32 = e.parse().unwrap();
            format!("{mantissa}e{}{}", if e < 0 { "-" } else { "+" }, e.abs())
        }
    }
}

fn raw_kind(k: RawKind) -> &'static str {
    match k {
        RawKind::String => "string",
        RawKind::Hash => "hash",
        RawKind::Zset => "zset",
        RawKind::Client => "client",
        RawKind::Config => "config",
        RawKind::Unknown => "unknown",
    }
}

fn run(fn_name: &str, a: &[Value]) -> Value {
    match fn_name {
        "escapeKeyName" => json!(keys::escape_key_name(s(&a[0]))),
        "unescapeKeyName" => json!(keys::unescape_key_name(s(&a[0]))),
        "serverNamespacePrefix" => json!(keys::server_namespace_prefix(s(&a[0]))),
        "decodeServerId" => json!(keys::decode_server_id(s(&a[0]))),
        "splitNamespace" => {
            let n = keys::split_namespace(s(&a[0]));
            json!({ "server": n.server, "key": n.key })
        }
        "configKey" => json!(keys::config_key(s(&a[0]))),
        "zsetIndexPrefix" => json!(keys::zset_index_prefix(s(&a[0]))),
        "zsetIndexEnd" => json!(keys::zset_index_end(s(&a[0]))),
        "zsetIndexNamePrefix" => json!(keys::zset_index_name_prefix(s(&a[0]))),
        "storagePrefix" => json!(keys::storage_prefix(s(&a[0]), s(&a[1]))),
        "storageKey" => json!(keys::storage_key(s(&a[0]), s(&a[1]), opt(&a[2]))),
        "dataKey" => json!(keys::data_key(kind(&a[0]), s(&a[1]), opt(&a[2]))),
        "clientDataKey" => json!(keys::client_data_key(
            kind(&a[0]),
            s(&a[1]),
            s(&a[2]),
            opt(&a[3])
        )),
        "parseStorageKey" => match keys::parse_storage_key(s(&a[0])) {
            None => Value::Null,
            Some(p) => match p.field {
                None => json!({ "kind": p.kind, "name": p.name }),
                Some(f) => json!({ "kind": p.kind, "name": p.name, "field": f }),
            },
        },
        "readableStorageKey" => json!(keys::readable_storage_key(s(&a[0]))),
        "parseKind" => json!(raw_kind(keys::parse_kind(s(&a[0])))),
        "isDerivedKey" => json!(keys::is_derived_key(s(&a[0]))),
        "parseAnyZsetIndexKey" => match keys::parse_any_zset_index_key(s(&a[0])) {
            None => Value::Null,
            Some(e) => json!({ "name": e.name, "score": js_number(e.score), "member": e.member }),
        },
        "parseZsetIndexKey" => match keys::parse_zset_index_key(s(&a[0]), s(&a[1])) {
            None => Value::Null,
            Some((score, member)) => json!({ "score": js_number(score), "member": member }),
        },
        "encodeScore" => json!(keys::encode_score(score(&a[0]))),
        "decodeScore" => json!(js_number(keys::decode_score(s(&a[0])).unwrap())),
        "zsetIndexKey" => json!(keys::zset_index_key(s(&a[0]), score(&a[1]), s(&a[2]))),
        "sortedScores" => {
            let mut scores = vec![
                0.0,
                -0.0,
                1.0,
                -1.0,
                0.5,
                -0.5,
                1.5,
                100.0,
                -100.0,
                1e-300,
                -1e-300,
                5e-324,
                -5e-324,
                1e300,
                -1e300,
                f64::MAX,
                -f64::MAX,
                9007199254740991.0,
                f64::INFINITY,
                f64::NEG_INFINITY,
                std::f64::consts::PI,
            ];
            scores.sort_by(f64::total_cmp);
            let mut encoded: Vec<String> = scores.iter().map(|&x| keys::encode_score(x)).collect();
            // -0 and 0 encode the same; JS sorted them as equal (stable), total_cmp puts -0 first.
            encoded.sort();
            json!(encoded)
        }
        "ttlIndexKey" => json!(keys::ttl_index_key(a[0].as_i64().unwrap(), s(&a[1]))),
        "ttlIndexRange" => {
            let (gte, lte) = keys::ttl_index_range(a[0].as_u64().unwrap());
            json!({ "gte": gte, "lte": lte })
        }
        "KIND_TYPE_NAMES" => json!(keys::kind_type_name(s(&a[0]))),
        "DATA_PREFIXES" => json!(keys::DATA_PREFIXES),
        "DERIVED_PREFIXES" => json!(keys::DERIVED_PREFIXES),
        other => panic!("golden case for unknown function {other}"),
    }
}

#[test]
fn keys_match_node_golden_values() {
    let text = include_str!("golden/keys.json");
    let cases: Vec<Value> = serde_json::from_str(text).unwrap();
    assert!(cases.len() > 7000, "only {} golden cases", cases.len());
    let mut failures = Vec::new();
    for case in &cases {
        let fn_name = s(&case["fn"]);
        let got = run(fn_name, case["args"].as_array().unwrap());
        if got != case["out"] {
            failures.push(format!(
                "{fn_name}{}: Node {} Rust {got}",
                case["args"], case["out"]
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} cases differ:\n{}",
        failures.len(),
        cases.len(),
        failures[..failures.len().min(20)].join("\n")
    );
}
