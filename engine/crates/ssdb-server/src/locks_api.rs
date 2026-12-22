//! Lock and coordination operations for the native API (step 12.6), next to
//! the 95 frozen ones like the 12.4 and 12.5 additions. Lock names are scoped
//! to the caller's namespace.
//! Design: `docs/superpowers/specs/2026-12-22-locks.md`.
use crate::streams_api::{
    MAX_BLOCK_MS, arg, bad, number_option, object, option, options, text, whole,
};
use ssdb_core::{
    blocking::WaitKey,
    coord::{Lease, LockMode, election_key, lock_key},
    core::{Core, Result},
    value::Value,
};
use ssdb_storage::Storage;
use std::time::Duration;

/// Name and read-only flag of each lock operation.
pub const OPERATIONS: &[(&str, bool)] = &[
    ("lockAcquire", false),
    ("lockRenew", false),
    ("lockRelease", false),
    ("lockValid", true),
    ("lockInfo", true),
    ("leaderElect", false),
    ("leaderGet", true),
    ("leaderResign", false),
    ("lockNames", true),
];

/// Example arguments for the dashboard and `GET /v1`, as JSON.
pub fn example(name: &str) -> &'static str {
    match name {
        "lockAcquire" => r#"["invoice-42", "worker-1", {"ttl": 30000, "block": 5000}]"#,
        "lockRenew" => r#"["invoice-42", "worker-1", 30000]"#,
        "lockRelease" => r#"["invoice-42", "worker-1"]"#,
        "lockValid" => r#"["invoice-42", 1]"#,
        "lockInfo" => r#"["invoice-42"]"#,
        "lockNames" => "[]",
        "leaderElect" => r#"["nightly-report", "node-1", {"ttl": 15000}]"#,
        "leaderResign" => r#"["nightly-report", "node-1"]"#,
        _ => r#"["nightly-report"]"#,
    }
}

const RECHECK: Duration = Duration::from_secs(1);
const DEFAULT_TTL_MS: u64 = 30_000;

fn lease(l: Option<Lease>) -> Value {
    l.map_or(Value::Null, |l| {
        object(vec![
            ("token", Value::Number(l.token as f64)),
            ("expiresAt", Value::Number(l.expires_at as f64)),
        ])
    })
}

/// Run a lock operation. `prefix` is the caller's namespace prefix.
pub async fn call<S: Storage>(
    core: &Core<S>,
    prefix: &str,
    name: &str,
    args: &[Value],
) -> Result<Value> {
    if name == "lockNames" {
        // Locks and leader elections: [{ name, kind: "lock" | "election" }].
        let mut out = Vec::new();
        for (family, kind) in [("lk", "lock"), ("le", "election")] {
            for n in core
                .record_names(family, prefix, crate::queues_api::MAX_NAMES)
                .await?
            {
                out.push(object(vec![
                    ("name", Value::String(n)),
                    ("kind", Value::String(kind.into())),
                ]));
            }
        }
        return Ok(Value::Array(out));
    }
    let target = format!("{prefix}{}", text(args, 0, "lock name")?);
    match name {
        "lockAcquire" | "leaderElect" => {
            let owner = text(
                args,
                1,
                if name == "lockAcquire" {
                    "owner"
                } else {
                    "candidate"
                },
            )?
            .to_string();
            let o = options(args, 2)?;
            let ttl = number_option(o, "ttl")?.unwrap_or(DEFAULT_TTL_MS);
            let limit = number_option(o, "limit")?
                .unwrap_or(1)
                .min(u64::from(u32::MAX)) as u32;
            let mode = match option(o, "mode") {
                None => LockMode::Write,
                Some(Value::String(m)) if m == "write" => LockMode::Write,
                Some(Value::String(m)) if m == "read" && name == "lockAcquire" => LockMode::Read,
                Some(_) => return Err(bad("mode must be \"write\" or \"read\"")),
            };
            let block = number_option(o, "block")?;
            if block.is_some_and(|ms| ms > MAX_BLOCK_MS) {
                return Err(bad(format!("block can be at most {MAX_BLOCK_MS} ms")));
            }
            let key = if name == "lockAcquire" {
                lock_key(&target)
            } else {
                election_key(&target)
            };
            let wait = block.map(|ms| {
                (
                    core.wait_keys(&[WaitKey::Record(key)]),
                    tokio::time::Instant::now() + Duration::from_millis(ms),
                )
            });
            loop {
                let (granted, free_at) = if name == "lockAcquire" {
                    core.lock_acquire(&target, &owner, ttl, limit, mode).await?
                } else {
                    core.leader_elect(&target, &owner, ttl).await?
                };
                let Some((waiter, deadline)) = &wait else {
                    return Ok(lease(granted));
                };
                let now = tokio::time::Instant::now();
                if granted.is_some() || now >= *deadline {
                    return Ok(lease(granted));
                }
                let mut pause = (*deadline - now).min(RECHECK);
                if let Some(at) = free_at {
                    pause = pause.min(Duration::from_millis(at.saturating_sub(core.now()).max(1)));
                }
                tokio::select! {
                    () = waiter.changed() => {}
                    () = tokio::time::sleep(pause) => {}
                }
            }
        }
        "lockRenew" => {
            let ttl = match args.get(2) {
                None | Some(Value::Undefined | Value::Null) => DEFAULT_TTL_MS,
                Some(v) => whole(v, "ttl")?,
            };
            Ok(lease(
                core.lock_renew(&target, text(args, 1, "owner")?, ttl)
                    .await?,
            ))
        }
        "lockRelease" => Ok(Value::Bool(
            core.lock_release(&target, text(args, 1, "owner")?).await?,
        )),
        "lockValid" => Ok(Value::Bool(
            core.lock_valid(&target, whole(arg(args, 1, "token")?, "token")?)
                .await?,
        )),
        "lockInfo" => core.lock_info(&target).await,
        "leaderGet" => core.leader_get(&target).await,
        "leaderResign" => Ok(Value::Bool(
            core.leader_resign(&target, text(args, 1, "candidate")?)
                .await?,
        )),
        _ => Err(bad(format!("Unknown operation: {name}"))),
    }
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
    fn token(v: &Value) -> f64 {
        match v {
            Value::Object(f) => match f.iter().find(|(k, _)| k == "token").unwrap().1 {
                Value::Number(n) => n,
                _ => panic!(),
            },
            other => panic!("not a lease: {other:?}"),
        }
    }

    #[tokio::test]
    async fn locks_and_leaders_over_the_native_api() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let first = call(
            &db,
            "app",
            "lockAcquire",
            j(r#"["inv", "w1", {"ttl": 5000}]"#),
        )
        .await
        .unwrap();
        assert_eq!(token(&first), 1.0);
        assert_eq!(
            call(&db, "app", "lockAcquire", j(r#"["inv", "w2"]"#))
                .await
                .unwrap(),
            Value::Null
        );
        assert!(
            token(
                &call(&db, "other", "lockAcquire", j(r#"["inv", "w2"]"#))
                    .await
                    .unwrap()
            ) == 1.0,
            "per namespace"
        );
        assert_eq!(
            call(&db, "app", "lockValid", j(r#"["inv", 1]"#))
                .await
                .unwrap(),
            Value::Bool(true)
        );
        assert_eq!(
            token(
                &call(&db, "app", "lockRenew", j(r#"["inv", "w1", 1000]"#))
                    .await
                    .unwrap()
            ),
            1.0
        );
        assert_eq!(
            call(&db, "app", "lockRelease", j(r#"["inv", "w1"]"#))
                .await
                .unwrap(),
            Value::Bool(true)
        );
        assert_eq!(
            token(
                &call(&db, "app", "lockAcquire", j(r#"["inv", "w2"]"#))
                    .await
                    .unwrap()
            ),
            2.0
        );

        assert!(
            call(&db, "app", "lockAcquire", j(r#"["s", "a", {"limit": 2}]"#))
                .await
                .unwrap()
                != Value::Null
        );
        assert!(
            call(&db, "app", "lockAcquire", j(r#"["s", "b", {"limit": 2}]"#))
                .await
                .unwrap()
                != Value::Null
        );
        assert_eq!(
            call(&db, "app", "lockAcquire", j(r#"["s", "c", {"limit": 2}]"#))
                .await
                .unwrap(),
            Value::Null
        );
        assert!(
            call(
                &db,
                "app",
                "lockAcquire",
                j(r#"["r", "a", {"mode": "read"}]"#)
            )
            .await
            .unwrap()
                != Value::Null
        );
        assert_eq!(
            call(&db, "app", "lockAcquire", j(r#"["r", "w"]"#))
                .await
                .unwrap(),
            Value::Null
        );

        assert!(
            call(&db, "app", "leaderElect", j(r#"["cron", "n1"]"#))
                .await
                .unwrap()
                != Value::Null
        );
        assert_eq!(
            call(&db, "app", "leaderElect", j(r#"["cron", "n2"]"#))
                .await
                .unwrap(),
            Value::Null
        );
        let leader = call(&db, "app", "leaderGet", j(r#"["cron"]"#))
            .await
            .unwrap();
        assert!(matches!(&leader, Value::Object(f) if f[0].1 == Value::String("n1".into())));
        assert!(
            call(
                &db,
                "app",
                "lockAcquire",
                j(r#"["x", "a", {"mode": "both"}]"#)
            )
            .await
            .is_err()
        );
        assert!(
            call(&db, "app", "lockAcquire", j(r#"["x", "a", {"ttl": 0}]"#))
                .await
                .is_err()
        );
        assert!(
            call(
                &db,
                "app",
                "lockAcquire",
                j(r#"["x", "a", {"block": 60001}]"#)
            )
            .await
            .is_err()
        );
    }

    #[tokio::test]
    async fn blocking_acquire_wakes_on_release() {
        let db = Arc::new(
            Core::open(MemStorage::new(), Default::default())
                .await
                .unwrap(),
        );
        call(
            &db,
            "app",
            "lockAcquire",
            j(r#"["m", "a", {"ttl": 30000}]"#),
        )
        .await
        .unwrap();
        let waiting = {
            let db = db.clone();
            tokio::spawn(async move {
                let started = std::time::Instant::now();
                let got = call(
                    &db,
                    "app",
                    "lockAcquire",
                    j(r#"["m", "b", {"block": 5000}]"#),
                )
                .await
                .unwrap();
                (got, started.elapsed())
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        call(&db, "app", "lockRelease", j(r#"["m", "a"]"#))
            .await
            .unwrap();
        let (got, waited) = waiting.await.unwrap();
        assert_eq!(token(&got), 2.0);
        assert!(
            waited < std::time::Duration::from_secs(2),
            "woke on the release: {waited:?}"
        );
        let timed_out = call(&db, "app", "lockAcquire", j(r#"["m", "c", {"block": 50}]"#))
            .await
            .unwrap();
        assert_eq!(timed_out, Value::Null);
    }
}
