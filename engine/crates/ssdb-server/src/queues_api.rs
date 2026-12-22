//! Job queue operations for the native API (step 12.5). Like the 12.4 stream
//! operations they sit next to the 95 frozen ones and are reached through
//! HTTP RPC, REST `POST /v1/<name>`, gRPC `Call` and the dashboard; queue
//! names are scoped to the caller's namespace.
//! Design: `docs/superpowers/specs/2026-12-22-job-queues.md`.
use crate::streams_api::{
    MAX_BLOCK_MS, arg, bad, n, number_option, object, option, options, s, text, whole,
};
use ssdb_core::{
    blocking::WaitKey,
    core::{Core, Result},
    queue::{AddOptions, Backoff, Repeat},
    value::Value,
};
use ssdb_storage::Storage;
use std::time::Duration;

/// Name and read-only flag of each queue operation.
pub const OPERATIONS: &[(&str, bool)] = &[
    ("queueAdd", false),
    ("queueReserve", false),
    ("queueAck", false),
    ("queueFail", false),
    ("queueExtend", false),
    ("queueProgress", false),
    ("queueGet", true),
    ("queueList", true),
    ("queueCounts", true),
    ("queuePause", false),
    ("queueResume", false),
    ("queueRateLimit", false),
    ("queueKeep", false),
    ("queueRetry", false),
    ("queueRemove", false),
    ("queueDelete", false),
    ("queueRepeats", true),
    ("queueNames", true),
];

/// Example arguments for the dashboard and `GET /v1`, as JSON.
pub fn example(name: &str) -> &'static str {
    match name {
        "queueAdd" => {
            r#"["emails", {"to": "ana@example.com"}, {"attempts": 3, "backoff": {"type": "exponential", "delay": 1000}}]"#
        }
        "queueReserve" => {
            r#"["emails", "worker-1", {"count": 1, "visibility": 30000, "block": 5000}]"#
        }
        "queueAck" => r#"["emails", "1", {"sent": true}]"#,
        "queueFail" => r#"["emails", "1", "SMTP timeout"]"#,
        "queueExtend" => r#"["emails", "1", 30000]"#,
        "queueProgress" => r#"["emails", "1", 50]"#,
        "queueGet" | "queueRetry" | "queueRemove" => r#"["emails", "1"]"#,
        "queueNames" => "[]",
        "queueList" => r#"["emails", "dead", {"start": 0, "count": 50}]"#,
        "queueRateLimit" => r#"["emails", {"max": 10, "per": 1000}]"#,
        "queueKeep" => r#"["emails", {"completed": 100, "dead": 1000}]"#,
        _ => r#"["emails"]"#,
    }
}

/// Whether `name` is a queue operation.
pub fn is_queue_operation(name: &str) -> bool {
    OPERATIONS.iter().any(|(n, _)| *n == name)
}

/// Longest visibility timeout, in milliseconds (one day).
pub const MAX_VISIBILITY_MS: u64 = 86_400_000;
const RECHECK: Duration = Duration::from_secs(1);

fn add_options(fields: &[(String, Value)]) -> Result<AddOptions> {
    let backoff = match option(fields, "backoff") {
        None => None,
        Some(Value::Number(ms)) => Some(Backoff {
            kind: "fixed".into(),
            delay: whole(&Value::Number(*ms), "backoff")?,
        }),
        Some(Value::Object(b)) => Some(Backoff {
            kind: match option(b, "type") {
                None => "fixed".into(),
                Some(Value::String(t)) => t.clone(),
                Some(_) => return Err(bad("backoff.type must be \"fixed\" or \"exponential\"")),
            },
            delay: number_option(b, "delay")?.unwrap_or(0),
        }),
        Some(_) => return Err(bad("backoff must be milliseconds or { type, delay }")),
    };
    let repeat = match option(fields, "repeat") {
        None => None,
        Some(Value::Object(r)) => Some(Repeat {
            every: number_option(r, "every")?,
            cron: match option(r, "cron") {
                None => None,
                Some(Value::String(c)) => Some(c.clone()),
                Some(_) => return Err(bad("repeat.cron must be a string")),
            },
            limit: number_option(r, "limit")?.map(|l| l.min(u64::from(u32::MAX)) as u32),
        }),
        Some(_) => return Err(bad("repeat must be { every } or { cron }")),
    };
    let priority = match option(fields, "priority") {
        None => 0,
        Some(Value::Number(p)) if p.fract() == 0.0 && p.abs() <= 1e15 => *p as i64,
        Some(_) => return Err(bad("priority must be a whole number")),
    };
    Ok(AddOptions {
        delay: number_option(fields, "delay")?.unwrap_or(0),
        priority,
        attempts: number_option(fields, "attempts")?
            .unwrap_or(1)
            .clamp(1, 1000) as u32,
        backoff,
        job_id: match option(fields, "jobId") {
            None => None,
            Some(Value::String(id)) if !id.is_empty() => Some(id.clone()),
            Some(Value::Number(id)) => Some(ssdb_core::js_json::number_to_string(*id)),
            Some(_) => return Err(bad("jobId must be a non-empty string")),
        },
        repeat,
    })
}

fn job_id(args: &[Value], i: usize) -> Result<String> {
    match arg(args, i, "job ID")? {
        Value::String(id) => Ok(id.clone()),
        Value::Number(id) => Ok(ssdb_core::js_json::number_to_string(*id)),
        _ => Err(bad(format!("Argument {} (job ID) must be a string", i + 1))),
    }
}
fn optional(args: &[Value], i: usize) -> Option<&Value> {
    args.get(i).filter(|v| !matches!(v, Value::Undefined))
}

/// Run a queue operation. `prefix` is the caller's namespace prefix
/// (empty for the dashboard's unscoped calls).
pub async fn call<S: Storage>(
    core: &Core<S>,
    prefix: &str,
    name: &str,
    args: &[Value],
) -> Result<Value> {
    if name == "queueNames" {
        return names(core, "q", prefix).await;
    }
    let queue = format!("{prefix}{}", text(args, 0, "queue name")?);
    match name {
        "queueAdd" => {
            let data = optional(args, 1).cloned().unwrap_or(Value::Null);
            Ok(s(core
                .queue_add(&queue, &data, &add_options(options(args, 2)?)?)
                .await?))
        }
        "queueReserve" => reserve(core, &queue, text(args, 1, "worker")?, options(args, 2)?).await,
        "queueAck" => Ok(Value::Bool(
            core.queue_ack(&queue, &job_id(args, 1)?, optional(args, 2))
                .await?,
        )),
        "queueFail" => {
            let error = match optional(args, 2) {
                None | Some(Value::Null) => "failed".to_string(),
                Some(Value::String(e)) => e.clone(),
                Some(other) => ssdb_core::js_json::stringify(&other.to_wire()),
            };
            Ok(core
                .queue_fail(&queue, &job_id(args, 1)?, &error)
                .await?
                .map_or(Value::Null, s))
        }
        "queueExtend" => {
            let ms = whole(arg(args, 2, "milliseconds")?, "milliseconds")?.min(MAX_VISIBILITY_MS);
            Ok(Value::Bool(
                core.queue_extend(&queue, &job_id(args, 1)?, ms).await?,
            ))
        }
        "queueProgress" => {
            core.queue_progress(&queue, &job_id(args, 1)?, arg(args, 2, "progress")?)
                .await?;
            Ok(Value::Bool(true))
        }
        "queueGet" => Ok(core
            .queue_get(&queue, &job_id(args, 1)?)
            .await?
            .unwrap_or(Value::Null)),
        "queueList" => {
            let o = options(args, 2)?;
            let start = number_option(o, "start")?.unwrap_or(0) as usize;
            let count = number_option(o, "count")?.unwrap_or(50).min(1000) as usize;
            Ok(Value::Array(
                core.queue_list(&queue, text(args, 1, "state")?, start, count)
                    .await?,
            ))
        }
        "queueCounts" => {
            let c = core.queue_counts(&queue).await?;
            Ok(object(vec![
                ("waiting", n(c.waiting)),
                ("delayed", n(c.delayed)),
                ("active", n(c.active)),
                ("completed", n(c.completed)),
                ("dead", n(c.dead)),
                ("paused", Value::Bool(c.paused)),
                ("repeats", n(c.repeats)),
            ]))
        }
        "queuePause" | "queueResume" => {
            core.queue_pause(&queue, name == "queuePause").await?;
            Ok(Value::Bool(true))
        }
        "queueRateLimit" => {
            let limit = match optional(args, 1) {
                None | Some(Value::Null) => None,
                Some(Value::Object(o)) => {
                    let max =
                        number_option(o, "max")?.ok_or_else(|| bad("rate limit needs max"))?;
                    let per =
                        number_option(o, "per")?.ok_or_else(|| bad("rate limit needs per (ms)"))?;
                    Some((max.min(u64::from(u32::MAX)) as u32, per))
                }
                Some(_) => return Err(bad("rate limit must be { max, per } or null")),
            };
            core.queue_rate_limit(&queue, limit).await?;
            Ok(Value::Bool(true))
        }
        "queueKeep" => {
            let o = options(args, 1)?;
            let completed = number_option(o, "completed")?.map(|n| n as usize);
            let dead = number_option(o, "dead")?.map(|n| n as usize);
            core.queue_keep(&queue, completed, dead).await?;
            Ok(Value::Bool(true))
        }
        "queueRetry" => Ok(Value::Bool(
            core.queue_retry(&queue, &job_id(args, 1)?).await?,
        )),
        "queueRemove" => Ok(Value::Bool(
            core.queue_remove(&queue, &job_id(args, 1)?).await?,
        )),
        "queueDelete" => Ok(Value::Bool(core.queue_delete(&queue).await?)),
        "queueRepeats" => Ok(Value::Array(core.queue_repeats(&queue).await?)),
        _ => Err(bad(format!("Unknown operation: {name}"))),
    }
}

/// `queueReserve(queue, worker, { count, visibility, block })`: up to `count`
/// jobs (default 1), each held for `visibility` ms (default 30 000). With
/// `block` (ms, at most 60 000) waits for a job: an add, a retry or a delayed
/// job coming due.
async fn reserve<S: Storage>(
    core: &Core<S>,
    queue: &str,
    worker: &str,
    o: &[(String, Value)],
) -> Result<Value> {
    let count = number_option(o, "count")?.unwrap_or(1) as usize;
    let visibility = number_option(o, "visibility")?.unwrap_or(30_000);
    if visibility == 0 || visibility > MAX_VISIBILITY_MS {
        return Err(bad(format!(
            "visibility must be 1 to {MAX_VISIBILITY_MS} ms"
        )));
    }
    let block = number_option(o, "block")?;
    if block.is_some_and(|ms| ms > MAX_BLOCK_MS) {
        return Err(bad(format!("block can be at most {MAX_BLOCK_MS} ms")));
    }
    let wait = block.map(|ms| {
        (
            core.wait_keys(&[WaitKey::Queue(queue.into())]),
            tokio::time::Instant::now() + Duration::from_millis(ms),
        )
    });
    loop {
        let (jobs, next_due) = core.queue_reserve(queue, worker, count, visibility).await?;
        let Some((waiter, deadline)) = &wait else {
            return Ok(Value::Array(jobs));
        };
        let now = tokio::time::Instant::now();
        if !jobs.is_empty() || now >= *deadline {
            return Ok(Value::Array(jobs));
        }
        let mut pause = (*deadline - now).min(RECHECK);
        if let Some(due) = next_due {
            pause = pause.min(Duration::from_millis(due.saturating_sub(core.now()).max(1)));
        }
        tokio::select! {
            () = waiter.changed() => {}
            () = tokio::time::sleep(pause) => {}
        }
    }
}

/// The most names `queueNames`, `streamNames` and `lockNames` return.
pub(crate) const MAX_NAMES: usize = 1000;

/// The names of one record family in the caller's namespace (step 12.9).
pub(crate) async fn names<S: Storage>(core: &Core<S>, kind: &str, prefix: &str) -> Result<Value> {
    let list = core.record_names(kind, prefix, MAX_NAMES).await?;
    Ok(Value::Array(list.into_iter().map(Value::String).collect()))
}

#[cfg(test)]
mod tests {
    use crate::rpc::call_full as call;
    use ssdb_core::{core::Core, value::Value};
    use ssdb_storage::MemStorage;
    use std::sync::Arc;

    fn j(text: &str) -> Value {
        Value::from_wire(ssdb_core::js_json::parse(text).unwrap())
    }
    fn get<'a>(v: &'a Value, k: &str) -> &'a Value {
        match v {
            Value::Object(f) => &f.iter().find(|(n, _)| n == k).unwrap().1,
            other => panic!("not an object: {other:?}"),
        }
    }

    #[tokio::test]
    async fn queue_lifecycle_over_the_native_api() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let add = |args: &'static str| call(&db, "app", "queueAdd", j(args));
        let id = add(r#"["emails", {"to": "a"}, {"attempts": 2}]"#)
            .await
            .unwrap();
        assert_eq!(id, Value::String("1".into()));
        assert_eq!(
            add(r#"["emails", 1, {"jobId": "x"}]"#).await.unwrap(),
            Value::String("x".into())
        );
        assert_eq!(
            add(r#"["emails", 2, {"jobId": "x"}]"#).await.unwrap(),
            Value::String("x".into())
        );

        let jobs = call(
            &db,
            "app",
            "queueReserve",
            j(r#"["emails", "w1", {"count": 5}]"#),
        )
        .await
        .unwrap();
        let Value::Array(jobs) = jobs else { panic!() };
        assert_eq!(jobs.len(), 2);
        assert_eq!(get(&jobs[0], "data"), &j(r#"{"to": "a"}"#));
        assert_eq!(
            call(&db, "app", "queueAck", j(r#"["emails", "1", "done"]"#))
                .await
                .unwrap(),
            Value::Bool(true)
        );
        assert_eq!(
            call(&db, "app", "queueFail", j(r#"["emails", "x", "boom"]"#))
                .await
                .unwrap(),
            Value::String("dead".into())
        );
        let counts = call(&db, "app", "queueCounts", j(r#"["emails"]"#))
            .await
            .unwrap();
        assert_eq!(
            (get(&counts, "completed"), get(&counts, "dead")),
            (&Value::Number(1.0), &Value::Number(1.0))
        );
        let other = call(&db, "other", "queueCounts", j(r#"["emails"]"#))
            .await
            .unwrap();
        assert_eq!(
            get(&other, "dead"),
            &Value::Number(0.0),
            "queues are per namespace"
        );

        assert!(
            call(
                &db,
                "app",
                "queueAdd",
                j(r#"["q", 1, {"backoff": {"type": "linear"}}]"#)
            )
            .await
            .is_err()
        );
        assert!(
            call(
                &db,
                "app",
                "queueAdd",
                j(r#"["q", 1, {"repeat": {"cron": "bad"}}]"#)
            )
            .await
            .is_err()
        );
        assert!(
            call(&db, "app", "queueList", j(r#"["q", "nope"]"#))
                .await
                .is_err()
        );
        assert!(
            call(
                &db,
                "app",
                "queueReserve",
                j(r#"["q", "w", {"block": 60001}]"#)
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn blocking_reserve_wakes_on_add() {
        let db = Arc::new(
            Core::open(MemStorage::new(), Default::default())
                .await
                .unwrap(),
        );
        let waiting = {
            let db = db.clone();
            tokio::spawn(async move {
                let started = std::time::Instant::now();
                let jobs = call(
                    &db,
                    "app",
                    "queueReserve",
                    j(r#"["work", "w", {"block": 5000}]"#),
                )
                .await
                .unwrap();
                (jobs, started.elapsed())
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        call(&db, "app", "queueAdd", j(r#"["work", "hello"]"#))
            .await
            .unwrap();
        let (jobs, waited) = waiting.await.unwrap();
        let Value::Array(jobs) = jobs else { panic!() };
        assert_eq!(jobs.len(), 1);
        assert!(
            waited < std::time::Duration::from_secs(2),
            "woke on the add: {waited:?}"
        );
        let empty = call(
            &db,
            "app",
            "queueReserve",
            j(r#"["work", "w", {"block": 50}]"#),
        )
        .await
        .unwrap();
        assert_eq!(empty, Value::Array(vec![]));
    }
}
