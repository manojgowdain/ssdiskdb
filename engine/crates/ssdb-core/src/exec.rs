//! Atomic `MULTI`/`EXEC` (Phase 12, step 12.8; design
//! `docs/superpowers/specs/2026-12-22-atomic-exec.md`).
//!
//! The queued commands run with their writes staged in memory (see
//! `ssdb_storage::staged`): each command sees the writes of the ones before
//! it, nothing reaches the store, and keyspace events are held back. The
//! caller then checks `WATCH` again and either commits everything as one
//! storage batch, so a crash leaves all or nothing, or drops it.
use crate::core::{Core, Result};
use ssdb_storage::{Batch, Storage};
use std::future::Future;

/// The writes and events of a transaction that ran but is not committed.
#[must_use = "commit it or drop it"]
pub struct Staged {
    batch: Batch,
    events: Vec<(String, Vec<u8>)>,
}

impl Staged {
    /// Storage operations in the batch.
    pub fn len(&self) -> usize {
        self.batch.len()
    }
    /// Whether the transaction wrote nothing.
    pub fn is_empty(&self) -> bool {
        self.batch.is_empty()
    }
}

impl<S: Storage> Core<S> {
    /// Run `body` with its writes staged.
    pub async fn run_staged<T>(&self, body: impl Future<Output = T>) -> (T, Staged) {
        let ((out, events), batch) = Box::pin(ssdb_storage::staged(
            crate::keyspace::holding_events(Box::pin(body)),
        ))
        .await;
        (out, Staged { batch, events })
    }

    /// Write a staged transaction as one batch, then publish its events.
    pub async fn commit_staged(&self, staged: Staged) -> Result<()> {
        if !staged.batch.is_empty() {
            self.commit_batch(staged.batch).await?;
        }
        for (channel, payload) in staged.events {
            self.publish_message(&channel, payload, None);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::core::Core;
    use crate::dispatch::dispatch;
    use crate::value::Value;
    use ssdb_storage::MemStorage;

    fn s(t: &str) -> Value {
        Value::String(t.into())
    }

    #[tokio::test]
    async fn staged_commands_see_each_other_and_commit_together() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        dispatch(&db, "set", &[s("n"), Value::Number(1.0)])
            .await
            .unwrap();
        let (seen, staged) = db
            .run_staged(async {
                dispatch(&db, "incr", &[s("n")]).await.unwrap();
                dispatch(&db, "hset", &[s("h"), s("f"), s("v")])
                    .await
                    .unwrap();
                dispatch(&db, "lpush", &[s("l"), Value::Array(vec![s("a"), s("b")])])
                    .await
                    .unwrap();
                (
                    dispatch(&db, "get", &[s("n")]).await.unwrap(),
                    dispatch(&db, "hgetall", &[s("h")]).await.unwrap(),
                    dispatch(
                        &db,
                        "lrange",
                        &[s("l"), Value::Number(0.0), Value::Number(-1.0)],
                    )
                    .await
                    .unwrap(),
                )
            })
            .await;
        assert_eq!(seen.0, Value::Number(2.0));
        assert_eq!(seen.1, Value::Object(vec![("f".into(), s("v"))]));
        assert_eq!(seen.2, Value::Array(vec![s("b"), s("a")]));
        // Not written yet: other readers still see the old state.
        assert_eq!(
            dispatch(&db, "get", &[s("n")]).await.unwrap(),
            Value::Number(1.0)
        );
        assert_eq!(
            dispatch(&db, "exists", &[s("h")]).await.unwrap(),
            Value::Bool(false)
        );
        db.commit_staged(staged).await.unwrap();
        assert_eq!(
            dispatch(&db, "get", &[s("n")]).await.unwrap(),
            Value::Number(2.0)
        );
        assert_eq!(
            dispatch(&db, "exists", &[s("l")]).await.unwrap(),
            Value::Bool(true)
        );
    }

    #[tokio::test]
    async fn a_dropped_transaction_leaves_no_trace_and_holds_its_events() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        db.set_keyspace_events("KEA").unwrap();
        let mut events = db.listen(
            "",
            vec![crate::pubsub::Pattern::Glob("__keyevent@0__:*".into())],
        );
        let ((), staged) = db
            .run_staged(async {
                dispatch(&db, "set", &[s("k"), s("v")]).await.unwrap();
            })
            .await;
        assert!(!staged.is_empty());
        drop(staged);
        assert_eq!(
            dispatch(&db, "exists", &[s("k")]).await.unwrap(),
            Value::Bool(false)
        );
        let quiet = tokio::time::timeout(std::time::Duration::from_millis(50), events.recv()).await;
        assert!(quiet.is_err(), "no event for a dropped transaction");
        let ((), staged) = db
            .run_staged(async {
                dispatch(&db, "set", &[s("k"), s("v")]).await.unwrap();
            })
            .await;
        db.commit_staged(staged).await.unwrap();
        assert_eq!(events.recv().await.unwrap().payload, b"k".to_vec());
    }
}
