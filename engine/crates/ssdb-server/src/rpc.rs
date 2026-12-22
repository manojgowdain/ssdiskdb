//! Scoped operation dispatch shared by the public transports.
use crate::{catalog::find_data, scope::Scope};
use ssdb_core::{
    core::{Core, CoreError, Result},
    scan::{KeyPageOptions, ScanKeysOptions, ScanOptions},
    value::Value,
};
use ssdb_storage::Storage;

/// Call a catalog operation from an authenticated namespace.
pub async fn call<S: Storage>(core: &Core<S>, id: &str, name: &str, args: Value) -> Result<Value> {
    if find_data(name).is_none() {
        return Err(CoreError::Type(format!("Unknown operation: {name}")));
    }
    let Value::Array(mut args) = args else {
        return Err(CoreError::Type("Arguments must be a JSON array".into()));
    };
    let scope = Scope::new(id);
    if crate::streams_api::is_stream_operation(name) {
        return crate::streams_api::call(core, scope.prefix(), name, &args).await;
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
