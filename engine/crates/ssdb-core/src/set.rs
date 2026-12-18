//! Sets are insertion-ordered arrays at `st:<name>` in Node 0.5.
use std::collections::{HashMap, HashSet};

use ssdb_storage::{Batch, Storage};

use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

// Strings are already keys. JSON.stringify(undefined) is a distinct Map key.
fn member_key(value: &Value) -> Option<String> {
    match value {
        Value::Undefined => None,
        Value::String(s) => Some(s.clone()),
        other => Some(other.to_storage_json()),
    }
}

#[derive(Default)]
struct Members {
    values: Vec<Value>,
    expires_at: Option<u64>,
}

impl<S: Storage> Core<S> {
    async fn read_set(&self, full: &str) -> Result<Option<Members>> {
        let Some(record) = self.read_live_record(full).await? else {
            return Ok(None);
        };
        let Value::Array(values) = decode_payload(&record.payload)? else {
            return Err(CoreError::Type(
                "WRONGTYPE Operation against a non-set key".into(),
            ));
        };
        Ok(Some(Members {
            values,
            expires_at: record.expires_at,
        }))
    }

    /// Add distinct members and return the number of new identities.
    #[ssdb_macros::operation(("sadd", false))]
    pub async fn sadd(&self, name: &str, values: &[Value]) -> Result<usize> {
        let full = keys::storage_key("st", name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let current = self.read_set(&full).await?.unwrap_or_default();
        let mut positions = HashMap::new();
        let mut members = Vec::with_capacity(current.values.len());
        // Rebuilding a JS Map keeps the first position and the last stored value.
        for member in current.values {
            let i = *positions
                .entry(member_key(&member))
                .or_insert(members.len());
            if i == members.len() {
                members.push(member);
            } else {
                members[i] = member;
            }
        }
        let initial = members.len();
        for value in values {
            if let std::collections::hash_map::Entry::Vacant(slot) =
                positions.entry(member_key(value))
            {
                slot.insert(members.len());
                members.push(value.clone());
            }
        }
        let added = members.len() - initial;
        self.write_record(
            &full,
            &encode_payload(&Value::Array(members)),
            current.expires_at,
            None,
        )
        .await?;
        Ok(added)
    }

    /// Remove matching members, preserving the order and expiry of survivors.
    #[ssdb_macros::operation(("srem", false))]
    pub async fn srem(&self, name: &str, values: &[Value]) -> Result<usize> {
        let full = keys::storage_key("st", name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let Some(mut current) = self.read_set(&full).await? else {
            return Ok(0);
        };
        let removals: HashSet<_> = values.iter().map(member_key).collect();
        let initial = current.values.len();
        current
            .values
            .retain(|v| !removals.contains(&member_key(v)));
        let removed = initial - current.values.len();
        if current.values.is_empty() {
            // Like list pops, Node leaves the old TTL row for the sweeper.
            let mut batch = Batch::new();
            batch.delete(full);
            self.commit_batch(batch).await?;
        } else {
            self.write_record(
                &full,
                &encode_payload(&Value::Array(current.values)),
                current.expires_at,
                None,
            )
            .await?;
        }
        Ok(removed)
    }

    /// Return the live set in insertion order.
    #[ssdb_macros::operation(("smembers", true))]
    pub async fn smembers(&self, name: &str) -> Result<Vec<Value>> {
        let full = keys::storage_key("st", name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        Ok(self.read_set(&full).await?.unwrap_or_default().values)
    }

    /// Test membership using Node's string or JSON identity.
    #[ssdb_macros::operation(("sismember", true))]
    pub async fn sismember(&self, name: &str, value: &Value) -> Result<bool> {
        let key = member_key(value);
        Ok(self
            .smembers(name)
            .await?
            .iter()
            .any(|v| member_key(v) == key))
    }

    /// Number of stored members, or zero for a missing set.
    #[ssdb_macros::operation(("scard", true))]
    pub async fn scard(&self, name: &str) -> Result<usize> {
        Ok(self.smembers(name).await?.len())
    }
}
