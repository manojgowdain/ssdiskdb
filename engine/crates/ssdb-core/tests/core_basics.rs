//! `Core` get / set / del / exists against Node 0.5 (`tests/golden/core-basics.json`,
//! written by `tests/golden/make-core-basics.cjs`): the same script of calls, with the same
//! clock, gives the same results and leaves the same records, byte for byte.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use ssdb_core::core::{Core, CoreError, CoreOptions, DelOptions, SetOptions};
use ssdb_core::js_json::{self, JsValue};
use ssdb_core::value::Value;
use ssdb_storage::{Direction, KeyRange, MemStorage, Storage};

fn get<'a>(v: &'a JsValue, key: &str) -> Option<&'a JsValue> {
    match v {
        JsValue::Object(o) => o.get(key),
        _ => None,
    }
}

fn arr(v: Option<&JsValue>) -> &[JsValue] {
    match v {
        Some(JsValue::Array(a)) => a,
        other => panic!("expected an array, got {other:?}"),
    }
}

fn s(v: &JsValue) -> &str {
    match v {
        JsValue::String(s) => s,
        other => panic!("expected a string, got {other}"),
    }
}

fn flag(o: Option<&JsValue>, key: &str) -> bool {
    matches!(o.and_then(|o| get(o, key)), Some(JsValue::Bool(true)))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

async fn run<S: Storage>(core: &Core<S>, op: &str, args: &[JsValue]) -> Result<Value, CoreError> {
    match op {
        "get" => Ok(core.get(s(&args[0])).await?.unwrap_or(Value::Undefined)),
        "exists" => Ok(Value::Bool(core.exists(s(&args[0])).await?)),
        "set" => {
            let o = args.get(2);
            let options = SetOptions {
                ttl: match o.and_then(|o| get(o, "ttl")) {
                    Some(JsValue::Number(n)) => Some(*n),
                    _ => None,
                },
                nx: flag(o, "nx"),
                xx: flag(o, "xx"),
                keep_ttl: flag(o, "keepTtl"),
                get: flag(o, "get"),
            };
            core.set(s(&args[0]), &Value::from_wire(args[1].clone()), &options)
                .await
        }
        "del" => {
            let r#type = args
                .get(1)
                .and_then(|o| get(o, "type"))
                .map(|t| s(t).to_string());
            Ok(Value::Number(f64::from(
                core.del(s(&args[0]), &DelOptions { r#type }).await?,
            )))
        }
        other => panic!("no such op {other}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn core_basics_match_node() {
    let golden = js_json::parse(include_str!("golden/core-basics.json")).unwrap();
    let steps = arr(get(&golden, "steps"));
    let results = arr(get(&golden, "results"));
    assert_eq!(steps.len(), results.len());
    assert!(steps.len() > 50, "only {} steps", steps.len());
    let clock = Arc::new(AtomicU64::new(0));
    if let Some(JsValue::Number(t)) = get(&steps[0], "clock") {
        clock.store(*t as u64, Ordering::SeqCst);
    }
    let c = Arc::clone(&clock);
    let core = Core::open(
        MemStorage::new(),
        CoreOptions {
            clock: Arc::new(move || c.load(Ordering::SeqCst)),
        },
    )
    .await
    .unwrap();

    let mut failures = Vec::new();
    for (i, (step, want)) in steps.iter().zip(results).enumerate() {
        if let Some(JsValue::Number(t)) = get(step, "clock") {
            clock.store(*t as u64, Ordering::SeqCst);
            continue;
        }
        let op = s(get(step, "op").unwrap());
        let args = arr(get(step, "args"));
        let got = match run(&core, op, args).await {
            Ok(v) => JsValue::String(js_json::stringify(&v.to_wire())),
            Err(e) => {
                let mut o = js_json::JsObject::new();
                o.insert(
                    "error",
                    JsValue::String(format!("{}: {}", e.name(), e.message())),
                );
                JsValue::Object(o)
            }
        };
        if &got != want {
            failures.push(format!(
                "step {i} {op} {}: Node {want} Rust {got}",
                JsValue::Array(args.to_vec())
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} results differ:\n{}",
        failures.len(),
        failures.join("\n")
    );

    let records: Vec<String> = core
        .storage()
        .inner()
        .iter(&KeyRange::all(), Direction::Forward, None, None)
        .unwrap()
        .into_iter()
        .map(|(k, v)| format!("{}\t{}", hex(&k), hex(&v)))
        .collect();
    let want: Vec<String> = arr(get(&golden, "records"))
        .iter()
        .map(|r| s(r).to_string())
        .collect();
    assert!(
        records == want,
        "records differ:\nNode {want:#?}\nRust {records:#?}"
    );
}
