//! Waiter registry for blocking operations (Phase 12, step 12.2).
//!
//! Design: `docs/superpowers/specs/2026-12-22-blocking.md`. A blocked client
//! registers the lists, sorted sets or streams it waits on; `commit_batch`
//! wakes it when a write touches one of them. Waking only says "try again":
//! the caller retries its pop under the key locks, so two waiters woken by one
//! push cannot both take the same item.
use crate::core::{Core, Result};
use crate::keys;
use crate::value::Value;
use ssdb_storage::{Batch, BatchOp, Storage};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::Notify;

/// A key a blocked client waits on, by its (namespaced) logical name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WaitKey {
    /// A list (`l:<name>`).
    List(String),
    /// A sorted set (its members, `z:<name>:<member>`).
    ZSet(String),
    /// A job queue (`q:<escaped name>`, step 12.5).
    Queue(String),
    /// Any record, by its full storage key (locks and elections, step 12.6).
    Record(String),
    /// A stream (`x:<name>`).
    Stream(String),
}
impl WaitKey {
    /// The storage key, and whether a write must match it exactly (else by prefix).
    fn raw(&self) -> (Vec<u8>, bool) {
        match self {
            Self::List(n) => (keys::storage_key("l", n, None).into_bytes(), true),
            Self::Stream(n) => (keys::storage_key("x", n, None).into_bytes(), true),
            Self::ZSet(n) => (keys::storage_key("z", n, Some("")).into_bytes(), false),
            Self::Queue(n) => (crate::queue::queue_key(n).into_bytes(), true),
            Self::Record(key) => (key.clone().into_bytes(), true),
        }
    }
}

struct Waiter {
    id: u64,
    keys: Vec<(Vec<u8>, bool)>,
    notify: Arc<Notify>,
}

/// All blocked clients of one engine.
#[derive(Default)]
pub(crate) struct Waiters {
    active: AtomicUsize,
    next: AtomicU64,
    list: Mutex<Vec<Waiter>>,
}
impl Waiters {
    /// The waiters a batch concerns; empty and cheap when nobody waits.
    pub(crate) fn touched_by(&self, batch: &Batch) -> Vec<Arc<Notify>> {
        if self.active.load(Ordering::Acquire) == 0 {
            return vec![];
        }
        let list = self.list.lock().unwrap();
        list.iter()
            .filter(|w| {
                batch.ops().iter().any(|op| {
                    let BatchOp::Put(key, _) = op else {
                        return false;
                    };
                    w.keys.iter().any(|(raw, exact)| {
                        if *exact {
                            key == raw
                        } else {
                            key.starts_with(raw)
                        }
                    })
                })
            })
            .map(|w| w.notify.clone())
            .collect()
    }
}

/// A registration; dropping it (a closed connection, a timeout) removes it.
pub struct KeyWait {
    waiters: Arc<Waiters>,
    id: u64,
    notify: Arc<Notify>,
}
impl KeyWait {
    /// Resolves after a write touched one of the keys since the last call.
    /// A write that happened before this call is not lost (a stored permit).
    pub async fn changed(&self) {
        self.notify.notified().await
    }
}
impl Drop for KeyWait {
    fn drop(&mut self) {
        let mut list = self.waiters.list.lock().unwrap();
        list.retain(|w| w.id != self.id);
        self.waiters.active.store(list.len(), Ordering::Release);
    }
}

impl<S: Storage> Core<S> {
    /// Register a wait on `keys`. Register before checking for data, then
    /// await [`KeyWait::changed`] when there was none.
    pub fn wait_keys(&self, keys: &[WaitKey]) -> KeyWait {
        let notify = Arc::new(Notify::new());
        let id = self.waiters.next.fetch_add(1, Ordering::Relaxed);
        let mut list = self.waiters.list.lock().unwrap();
        list.push(Waiter {
            id,
            keys: keys.iter().map(WaitKey::raw).collect(),
            notify: notify.clone(),
        });
        self.waiters.active.store(list.len(), Ordering::Release);
        KeyWait {
            waiters: self.waiters.clone(),
            id,
            notify,
        }
    }

    /// Number of registered waits (for tests and stats).
    pub fn blocked_clients(&self) -> usize {
        self.waiters.active.load(Ordering::Acquire)
    }

    /// Atomically pop from one end of `source` and push onto one end of
    /// `destination` (Redis LMOVE). None when `source` is empty or absent.
    pub async fn lmove(
        &self,
        source: &str,
        destination: &str,
        from_left: bool,
        to_left: bool,
    ) -> Result<Option<Value>> {
        let src = keys::storage_key("l", source, None);
        let dst = keys::storage_key("l", destination, None);
        let _guard = self
            .locks
            .lock_many(&[src.as_bytes(), dst.as_bytes()])
            .await;
        self.lmove_locked(&src, &dst, from_left, to_left).await
    }

    /// Atomically remove and return up to `count` lowest (or highest, with
    /// `max`) members with their scores (Redis ZPOPMIN / ZPOPMAX).
    pub async fn zpop(&self, name: &str, count: usize, max: bool) -> Result<Vec<(String, f64)>> {
        let mut out = vec![];
        // A member taken by another client between the snapshot and the
        // lock is skipped and the snapshot retaken.
        while out.len() < count {
            let want = (count - out.len()) as f64;
            let snapshot = if max {
                self.zrevrange(name, 0., want - 1., true).await?
            } else {
                self.zrange(name, 0., want - 1., true).await?
            };
            if snapshot.is_empty() {
                break;
            }
            let mut progressed = false;
            for item in snapshot {
                let member = match &item {
                    Value::Object(fields) => {
                        fields.iter().find_map(|(k, v)| match (k.as_str(), v) {
                            ("member", Value::String(m)) => Some(m.clone()),
                            _ => None,
                        })
                    }
                    _ => None,
                };
                let Some(member) = member else { continue };
                let member = member.as_str();
                let full = keys::storage_key("z", name, Some(member));
                let _guard = self.locks.lock(full.as_bytes()).await;
                // Read under the lock (zscore would take the same lock again).
                let Some(record) = self.read_live_record(&full).await? else {
                    continue;
                };
                let Value::Number(score) = crate::value::decode_payload(&record.payload)? else {
                    continue;
                };
                if self.remove_live_record(&full).await? == 1 {
                    out.push((member.to_owned(), score));
                    progressed = true;
                }
            }
            // Nothing taken: others won every race; the next snapshot decides.
            let _ = progressed;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    fn s(v: &str) -> Value {
        Value::String(v.into())
    }
    async fn db() -> Arc<Core<ssdb_storage::MemStorage>> {
        Arc::new(
            Core::open(ssdb_storage::MemStorage::new(), Default::default())
                .await
                .unwrap(),
        )
    }

    #[tokio::test]
    async fn a_push_wakes_only_waiters_of_that_key() {
        let db = db().await;
        let jobs = db.wait_keys(&[WaitKey::List("jobs".into())]);
        let other = db.wait_keys(&[WaitKey::List("other".into())]);
        let scores = db.wait_keys(&[WaitKey::ZSet("board".into())]);
        assert_eq!(db.blocked_clients(), 3);
        db.rpush("jobs", &[s("a")]).await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), jobs.changed())
            .await
            .expect("woken");
        assert!(
            tokio::time::timeout(Duration::from_millis(50), other.changed())
                .await
                .is_err()
        );
        db.zset("board", "alice", 3., None).await.unwrap();
        tokio::time::timeout(Duration::from_secs(1), scores.changed())
            .await
            .expect("zset woken");
        drop((jobs, other, scores));
        assert_eq!(db.blocked_clients(), 0);
    }

    #[tokio::test]
    async fn lmove_and_zpop_are_atomic() {
        let db = db().await;
        db.rpush("src", &[s("a"), s("b")]).await.unwrap();
        assert_eq!(
            db.lmove("src", "dst", true, false).await.unwrap(),
            Some(s("a"))
        );
        assert_eq!(
            db.lmove("src", "src", false, true).await.unwrap(),
            Some(s("b"))
        );
        assert_eq!(db.lmove("none", "dst", true, true).await.unwrap(), None);
        for (m, s) in [("a", 1.), ("b", 2.), ("c", 3.)] {
            db.zset("z", m, s, None).await.unwrap();
        }
        assert_eq!(db.zpop("z", 1, true).await.unwrap(), vec![("c".into(), 3.)]);
        // Many concurrent pops take every member exactly once.
        for i in 0..50 {
            db.zset("many", &format!("m{i}"), i as f64, None)
                .await
                .unwrap();
        }
        let tasks: Vec<_> = (0..10)
            .map(|_| {
                let db = db.clone();
                tokio::spawn(async move {
                    let mut got = vec![];
                    loop {
                        let p = db.zpop("many", 1, false).await.unwrap();
                        if p.is_empty() {
                            return got;
                        }
                        got.extend(p);
                    }
                })
            })
            .collect();
        let mut all = vec![];
        for t in tasks {
            all.extend(t.await.unwrap());
        }
        all.sort_by(|a, b| a.1.total_cmp(&b.1));
        assert_eq!(all.len(), 50);
        assert!(all.windows(2).all(|w| w[0].0 != w[1].0));
    }
}
