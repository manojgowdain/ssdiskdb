//! Session-local MULTI. Reads and other sessions use the underlying Core directly.
use crate::{
    core::{Core, CoreError, Record, Result},
    keys,
    value::Value,
};
use ssdb_storage::Storage;
use std::{collections::BTreeMap, future::Future, pin::Pin};

type Write<'a> = Pin<Box<dyn Future<Output = Result<Value>> + Send + 'a>>;

/// Queued writes are polled sequentially, without rollback or isolation.
pub struct Session<'a, S: Storage> {
    core: &'a Core<S>,
    queue: Option<Vec<Write<'a>>>,
    watched: BTreeMap<String, Option<Record>>,
}
impl<S: Storage> Core<S> {
    /// Create independent transaction state for a caller.
    pub fn session(&self) -> Session<'_, S> {
        Session {
            core: self,
            queue: None,
            watched: BTreeMap::new(),
        }
    }
}
impl<'a, S: Storage> Session<'a, S> {
    /// Start a fresh queue, retaining WATCH.
    pub fn multi(&mut self) -> bool {
        self.queue = Some(vec![]);
        true
    }
    /// Submit a lazy core write. Execution and validation wait until EXEC in MULTI.
    pub async fn write(
        &mut self,
        operation: impl Future<Output = Result<Value>> + Send + 'a,
    ) -> Result<Value> {
        self.core.assert_writable()?;
        if let Some(queue) = &mut self.queue {
            queue.push(Box::pin(operation));
            return Ok(Value::String("QUEUED".into()));
        }
        operation.await
    }
    /// Snapshot the raw string records, including expiry.
    pub async fn watch(&mut self, keys: &[&str]) -> Result<bool> {
        for key in keys {
            let full = keys::storage_key("s", key, None);
            let record = self.core.read_record(&full).await?;
            self.watched.insert(full, record);
        }
        Ok(true)
    }
    /// Forget all watched records.
    pub fn unwatch(&mut self) -> bool {
        self.watched.clear();
        true
    }
    /// Cancel queued operations and watches.
    pub fn discard(&mut self) -> bool {
        self.queue = None;
        self.unwatch()
    }
    /// Check WATCH once and stop at the first failing write.
    pub async fn exec(&mut self) -> Result<Vec<Value>> {
        let queue = self
            .queue
            .take()
            .ok_or(CoreError::Transaction("EXEC without MULTI"))?;
        if !queue.is_empty() {
            if let Err(e) = self.core.assert_writable() {
                self.unwatch();
                return Err(e);
            }
        }
        for (key, record) in &self.watched {
            if &self.core.read_record(key).await? != record {
                self.unwatch();
                return Err(CoreError::Transaction(
                    "Transaction aborted: watched key changed",
                ));
            }
        }
        let mut results = Vec::with_capacity(queue.len());
        for write in queue {
            results.push(write.await?);
        }
        self.unwatch();
        Ok(results)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ssdb_storage::MemStorage;
    #[tokio::test]
    async fn transaction_queue() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let inc = || async { db.incr("n", 1.).await.map(Value::Number) };
        let mut tx = db.session();
        assert_eq!(tx.exec().await.unwrap_err().message(), "EXEC without MULTI");
        tx.watch(&["n"]).await.unwrap();
        tx.multi();
        assert_eq!(
            tx.write(inc()).await.unwrap(),
            Value::String("QUEUED".into())
        );
        assert_eq!(db.get("n").await.unwrap(), None);
        inc().await.unwrap();
        assert_eq!(
            tx.exec().await.unwrap_err().message(),
            "Transaction aborted: watched key changed"
        );
        tx.multi();
        tx.write(inc()).await.unwrap();
        tx.discard();
        assert_eq!(tx.write(inc()).await.unwrap(), Value::Number(2.));
        tx.watch(&["n"]).await.unwrap();
        inc().await.unwrap();
        tx.unwatch();
        tx.multi();
        tx.write(inc()).await.unwrap();
        tx.multi();
        for _ in 0..2 {
            tx.write(inc()).await.unwrap();
        }
        assert_eq!(
            tx.exec().await.unwrap(),
            vec![Value::Number(4.), Value::Number(5.)]
        );
        tx.multi();
        tx.write(inc()).await.unwrap();
        tx.write(async { Err(CoreError::Type("bad".into())) })
            .await
            .unwrap();
        tx.write(inc()).await.unwrap();
        assert!(tx.exec().await.is_err());
        assert_eq!(db.get("n").await.unwrap(), Some(Value::Number(6.)));
    }
}
