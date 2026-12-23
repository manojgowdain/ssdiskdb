//! Per-key async locks, sharded: the Rust form of 0.5's `withKeyLock` / `withKeyLocks`
//! (`legacy/node-0.x/core/index.ts`).
//!
//! A key maps to one of a fixed number of shards (a hash of its bytes), and each shard is a
//! FIFO-fair `tokio::sync::Mutex`, so writers of one key run one at a time, in arrival order,
//! as in 0.5. Two keys that share a shard also wait for each other; with the default 4,096
//! shards that is rare and only costs a little concurrency, never correctness.
//!
//! Several keys are locked by taking their shards in ascending order, each shard once (0.5
//! sorts and dedupes the keys), so two multi-key operations can never deadlock.

use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};

use tokio::sync::{Mutex, MutexGuard};

/// Default number of shards.
pub const DEFAULT_SHARDS: usize = 4096;

/// The lock table.
#[derive(Debug)]
pub struct KeyLocks {
    shards: Box<[Mutex<()>]>,
}

/// Holds the locks of one or more keys; they are released when it is dropped.
#[derive(Debug)]
#[must_use = "the keys are unlocked as soon as the guard is dropped"]
pub struct KeyGuard<'a> {
    _guards: Vec<MutexGuard<'a, ()>>,
}

impl Default for KeyLocks {
    fn default() -> Self {
        Self::new(DEFAULT_SHARDS)
    }
}

impl KeyLocks {
    /// A table with `shards` shards (at least 1).
    pub fn new(shards: usize) -> Self {
        Self {
            shards: (0..shards.max(1)).map(|_| Mutex::new(())).collect(),
        }
    }

    /// Number of shards.
    pub fn shard_count(&self) -> usize {
        self.shards.len()
    }

    /// The shard of `key`. Stable for the life of the process.
    pub fn shard_of(&self, key: &[u8]) -> usize {
        // A fixed-key SipHash: the same key always lands in the same shard.
        let hash = BuildHasherDefault::<DefaultHasher>::default().hash_one(key);
        (hash % self.shards.len() as u64) as usize
    }

    /// Waits for `key`, in arrival order.
    pub async fn lock(&self, key: &[u8]) -> KeyGuard<'_> {
        KeyGuard {
            _guards: vec![self.shards[self.shard_of(key)].lock().await],
        }
    }

    /// Waits for every key of `keys` (duplicates allowed), taking their shards in ascending
    /// order so that no two callers can deadlock.
    pub async fn lock_many<K: AsRef<[u8]>>(&self, keys: &[K]) -> KeyGuard<'_> {
        self.lock_shards(keys.iter().map(|k| self.shard_of(k.as_ref())).collect())
            .await
    }

    /// Waits for `shards` (from [`shard_of`](Self::shard_of), duplicates allowed): like
    /// [`lock_many`](Self::lock_many) for a caller that does not keep its keys.
    pub async fn lock_shards(&self, mut shards: Vec<usize>) -> KeyGuard<'_> {
        shards.sort_unstable();
        shards.dedup();
        let mut guards = Vec::with_capacity(shards.len());
        for s in shards {
            guards.push(self.shards[s].lock().await);
        }
        KeyGuard { _guards: guards }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn shards_are_stable_and_in_range() {
        let locks = KeyLocks::new(16);
        for k in [&b""[..], b"a", b"s:user:1", b"\xff\xfe"] {
            let s = locks.shard_of(k);
            assert!(s < 16);
            assert_eq!(s, KeyLocks::new(16).shard_of(k));
        }
        assert_eq!(KeyLocks::new(0).shard_count(), 1);
    }

    #[tokio::test]
    async fn a_key_waits_for_its_holder() {
        let locks = Arc::new(KeyLocks::default());
        let guard = locks.lock(b"k").await;
        let l2 = Arc::clone(&locks);
        let waiter = tokio::spawn(async move {
            let _g = l2.lock_many(&[b"k".as_slice(), b"k"]).await;
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiter.is_finished(), "got the lock while it was held");
        drop(guard);
        tokio::time::timeout(Duration::from_secs(5), waiter)
            .await
            .unwrap()
            .unwrap();
    }

    /// 64 tasks increment random groups of keys with a read, a yield and a write: without
    /// the locks, increments would be lost; with crossing multi-key orders, a naive lock
    /// order would deadlock.
    #[tokio::test(flavor = "multi_thread", worker_threads = 8)]
    async fn stress_64_tasks_no_deadlock_no_lost_increment() {
        const TASKS: u64 = 64;
        const ROUNDS: u64 = 200;
        const KEYS: u64 = 24;
        // Few shards, so different keys share shards and multi-key locks overlap a lot.
        let locks = Arc::new(KeyLocks::new(8));
        let counters = Arc::new(std::sync::Mutex::new(HashMap::<String, u64>::new()));
        let expected = Arc::new(std::sync::Mutex::new(HashMap::<String, u64>::new()));
        let mut tasks = Vec::new();
        for t in 0..TASKS {
            let (locks, counters, expected) = (
                Arc::clone(&locks),
                Arc::clone(&counters),
                Arc::clone(&expected),
            );
            tasks.push(tokio::spawn(async move {
                let mut seed = t * 0x9E37_79B9 + 1;
                let mut next = move |n: u64| {
                    seed = seed
                        .wrapping_mul(6364136223846793005)
                        .wrapping_add(1442695040888963407);
                    (seed >> 33) % n
                };
                for _ in 0..ROUNDS {
                    let count = 1 + next(4);
                    // Unsorted, sometimes repeated: lock_many must cope.
                    let keys: Vec<String> =
                        (0..count).map(|_| format!("k{}", next(KEYS))).collect();
                    let _guard = locks.lock_many(&keys).await;
                    let mut unique = keys.clone();
                    unique.sort();
                    unique.dedup();
                    for k in &unique {
                        let v = *counters.lock().unwrap().get(k).unwrap_or(&0);
                        tokio::task::yield_now().await;
                        counters.lock().unwrap().insert(k.clone(), v + 1);
                        *expected.lock().unwrap().entry(k.clone()).or_default() += 1;
                    }
                }
            }));
        }
        let all = async {
            for t in tasks {
                t.await.unwrap();
            }
        };
        tokio::time::timeout(Duration::from_secs(60), all)
            .await
            .expect("deadlock: tasks did not finish");
        let counters = counters.lock().unwrap();
        let expected = expected.lock().unwrap();
        assert_eq!(*counters, *expected, "an increment was lost");
        assert!(expected.values().sum::<u64>() >= TASKS * ROUNDS);
    }
}
