//! Sorted-set members and their score index (Node 0.5).
use std::ops::Bound::{Excluded, Included};

use ssdb_storage::{Direction, KeyRange, Storage};

use crate::codec::decode_record;
use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

impl<S: Storage> Core<S> {
    /// Inserts or replaces a score and its optional TTL in milliseconds.
    /// Both cases return 1. write_record replaces the old index rows atomically.
    pub async fn zset(
        &self,
        name: &str,
        member: &str,
        score: f64,
        ttl: Option<f64>,
    ) -> Result<u32> {
        if !score.is_finite() {
            return Err(CoreError::Type("ERR value is not a valid float".into()));
        }
        let full = keys::storage_key("z", name, Some(member));
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        let _guard = self.locks.lock(full.as_bytes()).await;
        self.write_record(
            &full,
            &encode_payload(&Value::Number(score)),
            expires_at,
            None,
        )
        .await?;
        Ok(1)
    }

    /// Returns the stored value, removing expired records on access.
    pub async fn zget(&self, name: &str, member: &str) -> Result<Option<Value>> {
        let full = keys::storage_key("z", name, Some(member));
        let _guard = self.locks.lock(full.as_bytes()).await;
        match self.read_live_record(&full).await? {
            Some(r) => Ok(Some(decode_payload(&r.payload)?)),
            None => Ok(None),
        }
    }

    /// Only finite numeric values qualify as scores.
    pub async fn zscore(&self, name: &str, member: &str) -> Result<Option<f64>> {
        Ok(match self.zget(name, member).await? {
            Some(Value::Number(score)) if score.is_finite() => Some(score),
            _ => None,
        })
    }

    /// Removes the member and its index rows. Returns 1 for a live member.
    pub async fn zdel(&self, name: &str, member: &str) -> Result<u32> {
        let full = keys::storage_key("z", name, Some(member));
        let _guard = self.locks.lock(full.as_bytes()).await;
        self.remove_live_record(&full).await
    }

    /// Alias for zdel.
    pub async fn zrem(&self, name: &str, member: &str) -> Result<u32> {
        self.zdel(name, member).await
    }

    /// Counts live score index rows without deleting expired ones.
    pub async fn zcard(&self, name: &str) -> Result<usize> {
        let range = KeyRange {
            start: Included(keys::zset_index_prefix(name).into_bytes()),
            end: Excluded(keys::zset_index_end(name).into_bytes()),
        };
        let now = self.now();
        let rows = self
            .store
            .iter(range, Direction::Forward, None, None)
            .await?;
        Ok(rows
            .iter()
            .filter(|(_, raw)| decode_record(raw).expires_at.is_none_or(|at| at > now))
            .count())
    }
}
