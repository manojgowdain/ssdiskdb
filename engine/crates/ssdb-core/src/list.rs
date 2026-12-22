//! Lists use a single array payload at `l:<name>`, with one expiry for the whole list.
use ssdb_storage::{Batch, Storage};

use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

#[derive(Default)]
struct List {
    items: Vec<Value>,
    expires_at: Option<u64>,
}

fn position(index: f64, len: usize) -> f64 {
    if index < 0.0 {
        len as f64 + index
    } else {
        index
    }
}

impl<S: Storage> Core<S> {
    async fn read_list(&self, full: &str) -> Result<Option<List>> {
        let Some(record) = self.read_live_record(full).await? else {
            return Ok(None);
        };
        let Value::Array(items) = decode_payload(&record.payload)? else {
            return Err(CoreError::Type(
                "WRONGTYPE Operation against a non-list key".into(),
            ));
        };
        Ok(Some(List {
            items,
            expires_at: record.expires_at,
        }))
    }

    async fn save_list(&self, full: &str, list: List) -> Result<()> {
        self.write_record(
            full,
            &encode_payload(&Value::Array(list.items)),
            list.expires_at,
            None,
        )
        .await
    }

    async fn push_list(&self, name: &str, values: &[Value], left: bool) -> Result<usize> {
        let full = keys::storage_key("l", name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let mut list = self.read_list(&full).await?.unwrap_or_default();
        if left {
            // Prepend in one pass, in the order produced by repeated unshift calls.
            list.items.splice(..0, values.iter().rev().cloned());
        } else {
            list.items.extend_from_slice(values);
        }
        let len = list.items.len();
        self.save_list(&full, list).await?;
        Ok(len)
    }

    /// Prepend each argument in turn and return the new length.
    #[ssdb_macros::operation(("lpush", false))]
    pub async fn lpush(&self, name: &str, values: &[Value]) -> Result<usize> {
        self.push_list(name, values, true).await
    }

    /// Append the arguments in order and return the new length.
    #[ssdb_macros::operation(("rpush", false))]
    pub async fn rpush(&self, name: &str, values: &[Value]) -> Result<usize> {
        self.push_list(name, values, false).await
    }

    /// LMOVE body; the caller holds the locks of both lists.
    pub(crate) async fn lmove_locked(
        &self,
        src: &str,
        dst: &str,
        from_left: bool,
        to_left: bool,
    ) -> Result<Option<Value>> {
        let Some(mut source) = self.read_list(src).await? else {
            return Ok(None);
        };
        // A wrong-typed destination fails before anything changes.
        let mut target = if src == dst {
            None
        } else {
            Some(self.read_list(dst).await?.unwrap_or_default())
        };
        if source.items.is_empty() {
            return Ok(None);
        }
        let value = if from_left {
            source.items.remove(0)
        } else {
            source.items.pop().unwrap()
        };
        let list = target.as_mut().unwrap_or(&mut source);
        if to_left {
            list.items.insert(0, value.clone());
        } else {
            list.items.push(value.clone());
        }
        match target {
            Some(target) => {
                if source.items.is_empty() {
                    let mut batch = Batch::new();
                    batch.delete(src);
                    self.commit_batch(batch).await?;
                } else {
                    self.save_list(src, source).await?;
                }
                self.save_list(dst, target).await?;
            }
            None => self.save_list(src, source).await?,
        }
        Ok(Some(value))
    }

    async fn pop_list(&self, name: &str, left: bool) -> Result<Option<Value>> {
        let full = keys::storage_key("l", name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let Some(mut list) = self.read_list(&full).await? else {
            return Ok(None);
        };
        let value = if left && !list.items.is_empty() {
            Some(list.items.remove(0))
        } else {
            list.items.pop()
        };
        if list.items.is_empty() {
            // Node 0.5 deletes only the list record, leaving the TTL row for the sweeper.
            let mut batch = Batch::new();
            batch.delete(full);
            self.commit_batch(batch).await?;
        } else {
            self.save_list(&full, list).await?;
        }
        Ok(value)
    }

    /// Remove the first item, returning None for an empty or absent list.
    #[ssdb_macros::operation(("lpop", false))]
    pub async fn lpop(&self, name: &str) -> Result<Option<Value>> {
        self.pop_list(name, true).await
    }

    /// Remove the last item, returning None for an empty or absent list.
    #[ssdb_macros::operation(("rpop", false))]
    pub async fn rpop(&self, name: &str) -> Result<Option<Value>> {
        self.pop_list(name, false).await
    }

    async fn list_items(&self, name: &str) -> Result<Vec<Value>> {
        let full = keys::storage_key("l", name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        Ok(self.read_list(&full).await?.unwrap_or_default().items)
    }

    /// Inclusive range. Negative offsets count from the end.
    #[ssdb_macros::operation(("lrange", true))]
    pub async fn lrange(&self, name: &str, start: f64, stop: f64) -> Result<Vec<Value>> {
        if start.fract() != 0.0 || stop.fract() != 0.0 {
            return Err(CoreError::Range("LRANGE offsets must be integers".into()));
        }
        let items = self.list_items(name).await?;
        let first = position(start, items.len()).max(0.0) as usize;
        let end = (position(stop, items.len()) + 1.0).max(0.0) as usize;
        Ok(items.into_iter().take(end).skip(first).collect())
    }

    /// Length of the live list, or zero if absent.
    #[ssdb_macros::operation(("llen", true))]
    pub async fn llen(&self, name: &str) -> Result<usize> {
        Ok(self.list_items(name).await?.len())
    }

    /// Return one item by zero-based index, with -1 denoting the last item.
    #[ssdb_macros::operation(("lindex", true))]
    pub async fn lindex(&self, name: &str, index: f64) -> Result<Option<Value>> {
        if index.fract() != 0.0 {
            return Err(CoreError::Range("LINDEX index must be an integer".into()));
        }
        let items = self.list_items(name).await?;
        let i = position(index, items.len());
        if i < 0.0 {
            return Ok(None);
        }
        Ok(items.into_iter().nth(i as usize))
    }
}
