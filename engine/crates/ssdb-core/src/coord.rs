//! Locks and coordination (Phase 12, step 12.6; design
//! `docs/superpowers/specs/2026-12-22-locks.md`).
//!
//! One record per lock, `lk:<escaped name>` (leader elections use `le:`), holds
//! its current holders and a fencing counter. Every new lease gets the next
//! counter value, a **fencing token** that never goes down, so a store that
//! remembers the highest token it saw can refuse writes from a holder whose
//! lease already expired. The same record serves exclusive locks (`limit` 1),
//! semaphores (`limit` N) and read/write locks (`read` holders share; a
//! `write` holder excludes readers). The record stays after the last release
//! so the counter keeps increasing.
use crate::core::{Core, CoreError, Result};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};
use serde::{Deserialize, Serialize};
use ssdb_storage::Storage;

/// The storage key of lock `name`.
pub fn lock_key(name: &str) -> String {
    format!("lk:{}", keys::escape_key_name(name))
}
/// The storage key of leader election `group`.
pub fn election_key(group: &str) -> String {
    format!("le:{}", keys::escape_key_name(group))
}

/// Longest lease, in milliseconds (one day).
pub const MAX_TTL_MS: u64 = 86_400_000;
/// Most holders of one semaphore.
pub const MAX_LIMIT: u32 = 10_000;

fn bad(message: impl Into<String>) -> CoreError {
    CoreError::Type(message.into())
}

/// Shared (`Read`) or exclusive (`Write`) holding.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum LockMode {
    /// Exclusive, up to the lock's limit (1 for a plain lock).
    Write,
    /// Shared with other readers; excluded by writers.
    Read,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Holder {
    owner: String,
    token: u64,
    mode: LockMode,
    acquired_at: u64,
    expires_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
struct LockState {
    fence: u64,
    #[serde(default)]
    holders: Vec<Holder>,
}

/// A granted lease.
#[derive(Debug, Clone, PartialEq)]
pub struct Lease {
    /// The fencing token.
    pub token: u64,
    /// When the lease ends unless renewed (Unix ms).
    pub expires_at: u64,
}

impl Holder {
    fn to_value(&self) -> Value {
        Value::Object(vec![
            ("owner".into(), Value::String(self.owner.clone())),
            ("token".into(), Value::Number(self.token as f64)),
            (
                "mode".into(),
                Value::String(
                    if self.mode == LockMode::Read {
                        "read"
                    } else {
                        "write"
                    }
                    .into(),
                ),
            ),
            ("acquiredAt".into(), Value::Number(self.acquired_at as f64)),
            ("expiresAt".into(), Value::Number(self.expires_at as f64)),
        ])
    }
}

fn check_ttl(ttl: u64) -> Result<()> {
    if ttl == 0 || ttl > MAX_TTL_MS {
        return Err(bad(format!("ttl must be 1 to {MAX_TTL_MS} ms")));
    }
    Ok(())
}

impl<S: Storage> Core<S> {
    async fn with_lock_record<T>(
        &self,
        key: &str,
        edit: impl FnOnce(&mut LockState, u64) -> Result<T>,
    ) -> Result<T> {
        let _guard = self.locks.lock(key.as_bytes()).await;
        let before = match self.read_live_record(key).await? {
            Some(r) => match decode_payload(&r.payload) {
                Ok(Value::String(text)) => {
                    serde_json::from_str(&text).map_err(|_| bad("The lock record is damaged"))?
                }
                _ => return Err(bad("The lock record is damaged")),
            },
            None => LockState::default(),
        };
        let mut state = before.clone();
        let now = self.now();
        state.holders.retain(|h| h.expires_at > now);
        let result = edit(&mut state, now)?;
        if state != before {
            let text =
                serde_json::to_string(&state).map_err(|_| bad("The lock cannot be saved"))?;
            self.write_record(key, &encode_payload(&Value::String(text)), None, None)
                .await?;
        }
        Ok(result)
    }

    async fn acquire_at(
        &self,
        key: &str,
        owner: &str,
        ttl: u64,
        limit: u32,
        mode: LockMode,
    ) -> Result<(Option<Lease>, Option<u64>)> {
        check_ttl(ttl)?;
        if owner.is_empty() {
            return Err(bad("owner must not be empty"));
        }
        if limit == 0 || limit > MAX_LIMIT {
            return Err(bad(format!("limit must be 1 to {MAX_LIMIT}")));
        }
        self.with_lock_record(key, |state, now| {
            if let Some(h) = state.holders.iter_mut().find(|h| h.owner == owner) {
                if h.mode != mode {
                    return Err(bad("This owner already holds the lock in the other mode"));
                }
                h.expires_at = now + ttl;
                return Ok((
                    Some(Lease {
                        token: h.token,
                        expires_at: h.expires_at,
                    }),
                    None,
                ));
            }
            let writers = state
                .holders
                .iter()
                .filter(|h| h.mode == LockMode::Write)
                .count();
            let readers = state.holders.len() - writers;
            let free = match mode {
                LockMode::Read => writers == 0,
                LockMode::Write => readers == 0 && writers < limit as usize,
            };
            if !free {
                let next_free = state.holders.iter().map(|h| h.expires_at).min();
                return Ok((None, next_free));
            }
            state.fence += 1;
            let lease = Lease {
                token: state.fence,
                expires_at: now + ttl,
            };
            state.holders.push(Holder {
                owner: owner.into(),
                token: lease.token,
                mode,
                acquired_at: now,
                expires_at: lease.expires_at,
            });
            Ok((Some(lease), None))
        })
        .await
    }

    /// Try to take lock `name` for `owner` for `ttl` ms. `limit` > 1 makes it
    /// a semaphore; `Read` holders share it. Taking a lock you hold renews it
    /// (same token). `None` when it is taken; the second value is when the
    /// earliest current lease ends.
    pub async fn lock_acquire(
        &self,
        name: &str,
        owner: &str,
        ttl: u64,
        limit: u32,
        mode: LockMode,
    ) -> Result<(Option<Lease>, Option<u64>)> {
        self.acquire_at(&lock_key(name), owner, ttl, limit, mode)
            .await
    }

    async fn renew_at(&self, key: &str, owner: &str, ttl: u64) -> Result<Option<Lease>> {
        check_ttl(ttl)?;
        self.with_lock_record(key, |state, now| {
            Ok(state
                .holders
                .iter_mut()
                .find(|h| h.owner == owner)
                .map(|h| {
                    h.expires_at = now + ttl;
                    Lease {
                        token: h.token,
                        expires_at: h.expires_at,
                    }
                }))
        })
        .await
    }

    /// Extend `owner`'s lease to `ttl` ms from now; `None` if it was lost.
    pub async fn lock_renew(&self, name: &str, owner: &str, ttl: u64) -> Result<Option<Lease>> {
        self.renew_at(&lock_key(name), owner, ttl).await
    }

    async fn release_at(&self, key: &str, owner: &str) -> Result<bool> {
        self.with_lock_record(key, |state, _| {
            let before = state.holders.len();
            state.holders.retain(|h| h.owner != owner);
            Ok(state.holders.len() < before)
        })
        .await
    }

    /// Give up `owner`'s lease; false if it did not hold one.
    pub async fn lock_release(&self, name: &str, owner: &str) -> Result<bool> {
        self.release_at(&lock_key(name), owner).await
    }

    /// Whether `token` is a current lease of lock `name` (a fencing check).
    pub async fn lock_valid(&self, name: &str, token: u64) -> Result<bool> {
        self.with_lock_record(&lock_key(name), |state, _| {
            Ok(state.holders.iter().any(|h| h.token == token))
        })
        .await
    }

    /// `{ fence, holders: [{ owner, token, mode, acquiredAt, expiresAt }] }`.
    pub async fn lock_info(&self, name: &str) -> Result<Value> {
        self.with_lock_record(&lock_key(name), |state, _| {
            Ok(Value::Object(vec![
                ("fence".into(), Value::Number(state.fence as f64)),
                (
                    "holders".into(),
                    Value::Array(state.holders.iter().map(Holder::to_value).collect()),
                ),
            ]))
        })
        .await
    }

    /// Run for leader of `group` (or stay leader): `Some` with the lease when
    /// `candidate` is the leader, `None` while another candidate is.
    pub async fn leader_elect(
        &self,
        group: &str,
        candidate: &str,
        ttl: u64,
    ) -> Result<(Option<Lease>, Option<u64>)> {
        self.acquire_at(&election_key(group), candidate, ttl, 1, LockMode::Write)
            .await
    }

    /// The current leader of `group`: `{ leader, token, expiresAt }`, or null.
    pub async fn leader_get(&self, group: &str) -> Result<Value> {
        self.with_lock_record(&election_key(group), |state, _| {
            Ok(state.holders.first().map_or(Value::Null, |h| {
                Value::Object(vec![
                    ("leader".into(), Value::String(h.owner.clone())),
                    ("token".into(), Value::Number(h.token as f64)),
                    ("expiresAt".into(), Value::Number(h.expires_at as f64)),
                ])
            }))
        })
        .await
    }

    /// Step down as leader of `group`; false if `candidate` was not leader.
    pub async fn leader_resign(&self, group: &str, candidate: &str) -> Result<bool> {
        self.release_at(&election_key(group), candidate).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ssdb_storage::MemStorage;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU64, Ordering};

    async fn db() -> (Core<MemStorage>, Arc<AtomicU64>) {
        let clock = Arc::new(AtomicU64::new(1_000_000));
        let c = clock.clone();
        let options = crate::core::CoreOptions {
            clock: Arc::new(move || c.load(Ordering::SeqCst)),
            ..Default::default()
        };
        (Core::open(MemStorage::new(), options).await.unwrap(), clock)
    }

    #[tokio::test]
    async fn exclusive_lock_fencing_renew_expiry() {
        let (db, clock) = db().await;
        let (a, _) = db
            .lock_acquire("job", "a", 1000, 1, LockMode::Write)
            .await
            .unwrap();
        let a = a.unwrap();
        assert_eq!(a.token, 1);
        let (b, free_at) = db
            .lock_acquire("job", "b", 1000, 1, LockMode::Write)
            .await
            .unwrap();
        assert!(b.is_none());
        assert_eq!(free_at, Some(1_001_000));
        // Re-acquiring renews with the same token.
        clock.fetch_add(500, Ordering::SeqCst);
        let again = db
            .lock_acquire("job", "a", 1000, 1, LockMode::Write)
            .await
            .unwrap()
            .0
            .unwrap();
        assert_eq!((again.token, again.expires_at), (1, 1_001_500));
        assert!(db.lock_valid("job", 1).await.unwrap());
        // a's lease runs out: b gets a higher token, a's token is no longer valid.
        clock.fetch_add(1000, Ordering::SeqCst);
        assert!(
            db.lock_renew("job", "a", 1000).await.unwrap().is_none(),
            "lost"
        );
        let b = db
            .lock_acquire("job", "b", 1000, 1, LockMode::Write)
            .await
            .unwrap()
            .0
            .unwrap();
        assert_eq!(b.token, 2);
        assert!(!db.lock_valid("job", 1).await.unwrap());
        assert!(db.lock_release("job", "b").await.unwrap());
        assert!(!db.lock_release("job", "b").await.unwrap());
        let c = db
            .lock_acquire("job", "c", 1000, 1, LockMode::Write)
            .await
            .unwrap()
            .0
            .unwrap();
        assert_eq!(c.token, 3, "the counter survives release");
        assert!(
            db.lock_acquire("job", "c", 0, 1, LockMode::Write)
                .await
                .is_err()
        );
        assert!(
            db.lock_acquire("job", "", 10, 1, LockMode::Write)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn semaphores_read_write_and_leaders() {
        let (db, clock) = db().await;
        for owner in ["a", "b"] {
            assert!(
                db.lock_acquire("pool", owner, 1000, 2, LockMode::Write)
                    .await
                    .unwrap()
                    .0
                    .is_some()
            );
        }
        assert!(
            db.lock_acquire("pool", "c", 1000, 2, LockMode::Write)
                .await
                .unwrap()
                .0
                .is_none()
        );

        assert!(
            db.lock_acquire("doc", "r1", 1000, 1, LockMode::Read)
                .await
                .unwrap()
                .0
                .is_some()
        );
        assert!(
            db.lock_acquire("doc", "r2", 1000, 1, LockMode::Read)
                .await
                .unwrap()
                .0
                .is_some()
        );
        assert!(
            db.lock_acquire("doc", "w", 1000, 1, LockMode::Write)
                .await
                .unwrap()
                .0
                .is_none()
        );
        db.lock_release("doc", "r1").await.unwrap();
        db.lock_release("doc", "r2").await.unwrap();
        assert!(
            db.lock_acquire("doc", "w", 1000, 1, LockMode::Write)
                .await
                .unwrap()
                .0
                .is_some()
        );
        assert!(
            db.lock_acquire("doc", "r3", 1000, 1, LockMode::Read)
                .await
                .unwrap()
                .0
                .is_none()
        );
        assert!(
            db.lock_acquire("doc", "w", 1000, 1, LockMode::Read)
                .await
                .is_err(),
            "other mode"
        );

        let lead = db
            .leader_elect("cron", "n1", 1000)
            .await
            .unwrap()
            .0
            .unwrap();
        assert!(
            db.leader_elect("cron", "n2", 1000)
                .await
                .unwrap()
                .0
                .is_none()
        );
        let info = db.leader_get("cron").await.unwrap();
        assert!(matches!(&info, Value::Object(f) if f[0].1 == Value::String("n1".into())));
        clock.fetch_add(1000, Ordering::SeqCst);
        let next = db
            .leader_elect("cron", "n2", 1000)
            .await
            .unwrap()
            .0
            .unwrap();
        assert!(next.token > lead.token);
        assert!(db.leader_resign("cron", "n2").await.unwrap());
        assert_eq!(db.leader_get("cron").await.unwrap(), Value::Null);
        // Elections and locks with the same name are separate.
        assert_eq!(
            db.lock_info("cron").await.unwrap(),
            Value::Object(vec![
                ("fence".into(), Value::Number(0.0)),
                ("holders".into(), Value::Array(vec![])),
            ])
        );
    }
}

#[cfg(test)]
mod flush_tests {
    use super::*;
    use ssdb_storage::MemStorage;

    #[tokio::test]
    async fn namespace_flush_removes_locks_and_elections() {
        let db = Core::open(MemStorage::new(), Default::default())
            .await
            .unwrap();
        let (a, b) = (
            keys::server_namespace_prefix("a"),
            keys::server_namespace_prefix("b"),
        );
        for p in [&a, &b] {
            db.lock_acquire(&format!("{p}l"), "o", 1000, 1, LockMode::Write)
                .await
                .unwrap();
            db.leader_elect(&format!("{p}g"), "o", 1000).await.unwrap();
        }
        db.flush_namespace("a").await.unwrap();
        assert!(
            db.read_live_record(&lock_key(&format!("{a}l")))
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.read_live_record(&election_key(&format!("{a}g")))
                .await
                .unwrap()
                .is_none()
        );
        assert!(
            db.read_live_record(&lock_key(&format!("{b}l")))
                .await
                .unwrap()
                .is_some()
        );
        assert!(
            db.read_live_record(&election_key(&format!("{b}g")))
                .await
                .unwrap()
                .is_some()
        );
    }
}
