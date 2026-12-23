//! Scoped operation dispatch shared by the public transports.
use crate::{access::Caller, catalog::find_data, scope::Scope};
use ssdb_core::{
    core::{Core, CoreError, Result},
    scan::{KeyPageOptions, ScanKeysOptions, ScanOptions},
    value::Value,
};
use ssdb_storage::Storage;

/// Call a catalog operation from an authenticated namespace, within the
/// caller's scopes (step 13.2).
pub async fn call<S: Storage>(
    core: &Core<S>,
    caller: &Caller,
    name: &str,
    args: Value,
) -> Result<Value> {
    caller.check_rate()?;
    let Some(op) = find_data(name) else {
        return Err(CoreError::Type(format!("Unknown operation: {name}")));
    };
    crate::trace::operation(name, Some(&caller.id), run(core, caller, op, args)).await
}

async fn run<S: Storage>(
    core: &Core<S>,
    caller: &Caller,
    op: &crate::catalog::DataOperation,
    args: Value,
) -> Result<Value> {
    let name = op.name.as_str();
    caller.rules.check_operation(name, op.read_only)?;
    let Value::Array(mut args) = args else {
        return Err(CoreError::Type("Arguments must be a JSON array".into()));
    };
    let scope = Scope::for_caller(caller);
    if crate::added::category(name).is_some() {
        // Queue, stream and lock names count as keys; the operations without
        // one (queueNames, ...) cover the whole namespace.
        match args.first() {
            Some(Value::String(object)) => caller.rules.check_key(object)?,
            _ => caller.rules.check_whole_namespace(name)?,
        }
        return crate::added::call(core, scope.prefix(), name, &args).await;
    }
    if scope.arguments(name, &mut args)? {
        let result = ssdb_core::dispatch::dispatch(core, name, &args).await?;
        return if name == "xread" {
            scope.stream_result(result)
        } else {
            Ok(result)
        };
    }
    let options = args.first().cloned().unwrap_or(Value::Object(vec![]));
    match name {
        "keys" | "randomkey" | "dbsize" => {
            let pattern = match args.first() {
                None => "*",
                Some(Value::String(s)) => s,
                _ => return Err(CoreError::Type("Expected key pattern".into())),
            };
            let names = scope.keys(core, pattern).await?;
            match name {
                "keys" => Ok(Value::Array(names.into_iter().map(Value::String).collect())),
                "dbsize" => Ok(Value::Number(names.len() as f64)),
                _ => {
                    if names.is_empty() {
                        Ok(Value::Undefined)
                    } else {
                        let sample = getrandom::u64()
                            .map_err(|_| CoreError::Type("Random source unavailable".into()))?;
                        Ok(Value::String(
                            names[(sample % names.len() as u64) as usize].clone(),
                        ))
                    }
                }
            }
        }
        "scan" => scope.scan(core, ScanOptions::from_value(&options)).await,
        "scanKeys" => {
            scope
                .scan_keys(core, &ScanKeysOptions::from_value(&options)?)
                .await
        }
        "getAllKeysPage" => {
            scope
                .page(core, KeyPageOptions::from_value(&options)?)
                .await
        }
        "getAllKeys" => scope.all(core).await,
        "flush" | "flushall" => {
            scope.flush(core).await?;
            Ok(Value::Undefined)
        }
        _ => Err(CoreError::Type(format!(
            "{name} is not available to namespaced clients"
        ))),
    }
}

/// [`call`] with full access (tests).
#[cfg(test)]
pub async fn call_full<S: Storage>(
    core: &Core<S>,
    id: &str,
    name: &str,
    args: Value,
) -> Result<Value> {
    call(core, &Caller::full(id), name, args).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::access::Rules;
    use ssdb_core::js_json;
    use ssdb_storage::MemStorage;

    fn args(text: &str) -> Value {
        Value::from_wire(js_json::parse(text).unwrap())
    }
    fn caller(scopes: &str) -> Caller {
        Caller {
            id: "app".into(),
            rules: Rules::parse(scopes).unwrap(),
            throttled: None,
        }
    }
    fn forbidden(result: Result<Value>) -> bool {
        matches!(result, Err(CoreError::Forbidden(_)))
    }

    #[tokio::test]
    async fn scopes_limit_operations_and_keys() {
        let core = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let full = Caller::full("app");
        call(&core, &full, "set", args(r#"["cache:a","1"]"#))
            .await
            .unwrap();
        call(&core, &full, "set", args(r#"["secret","2"]"#))
            .await
            .unwrap();

        let reader = caller(r#"{"permissions":["read"]}"#);
        assert_eq!(
            call(&core, &reader, "get", args(r#"["cache:a"]"#))
                .await
                .unwrap(),
            Value::String("1".into())
        );
        assert!(forbidden(
            call(&core, &reader, "set", args(r#"["cache:a","x"]"#)).await
        ));
        assert!(forbidden(
            call(&core, &reader, "queueAdd", args(r#"["jobs",{}]"#)).await
        ));
        assert!(call(&core, &reader, "keys", args(r#"["*"]"#)).await.is_ok());

        let cache = caller(r#"{"keys":["cache:*"]}"#);
        call(&core, &cache, "set", args(r#"["cache:b","3"]"#))
            .await
            .unwrap();
        assert!(forbidden(
            call(&core, &cache, "get", args(r#"["secret"]"#)).await
        ));
        assert!(forbidden(
            call(&core, &cache, "mget", args(r#"[["cache:a","secret"]]"#)).await
        ));
        assert!(forbidden(
            call(&core, &cache, "rename", args(r#"["cache:a","secret"]"#)).await
        ));
        assert!(forbidden(
            call(
                &core,
                &cache,
                "batch",
                args(r#"[[{"type":"put","key":"secret","value":"x"}]]"#)
            )
            .await
        ));
        assert!(forbidden(
            call(&core, &cache, "keys", args(r#"["*"]"#)).await
        ));
        assert!(forbidden(call(&core, &cache, "flush", args("[]")).await));
        assert!(forbidden(
            call(&core, &cache, "queueNames", args("[]")).await
        ));
        assert!(forbidden(
            call(&core, &cache, "queueAdd", args(r#"["jobs",{}]"#)).await
        ));
        assert!(
            call(&core, &cache, "queueAdd", args(r#"["cache:jobs",{}]"#))
                .await
                .is_ok()
        );
        // Over the request limit: refused before anything runs.
        let over = Caller {
            throttled: Some(250),
            ..Caller::full("app")
        };
        assert!(matches!(
            call(&core, &over, "get", args(r#"["cache:a"]"#)).await,
            Err(CoreError::Limited(250))
        ));
        // Nothing was written by the refused calls.
        assert_eq!(
            call(&core, &full, "get", args(r#"["secret"]"#))
                .await
                .unwrap(),
            Value::String("2".into())
        );
    }
}
