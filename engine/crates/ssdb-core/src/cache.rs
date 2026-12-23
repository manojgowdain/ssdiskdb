//! Bounded string cache. The eviction index orders by frequency then access time.
use crate::{
    core::{Core, Record, Result},
    keys,
    value::{Value, decode_payload},
};
use ssdb_storage::{Batch, BatchOp, Storage};
use std::{
    collections::{BTreeMap, HashMap},
    hash::{BuildHasher, RandomState},
    sync::{Arc, Mutex, MutexGuard},
};

/// Eviction order.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Policy {
    /// Least recently used.
    #[default]
    Lru,
    /// Least frequently used, oldest first on ties.
    Lfu,
}
/// Bounds for a cache enabled at open.
#[derive(Clone, Debug)]
pub struct CacheOptions {
    /// Lifetime of cached misses, zero disables them.
    pub negative_ttl: u64,
    /// Require two misses before admission.
    pub second_hit: bool,
    /// At least one entry.
    pub max_entries: usize,
    /// Zero means unlimited.
    pub max_bytes: usize,
    /// Milliseconds, zero uses the record expiry alone.
    pub ttl: u64,
    /// Eviction order.
    pub policy: Policy,
}
impl Default for CacheOptions {
    fn default() -> Self {
        Self {
            negative_ttl: 0,
            second_hit: false,
            max_entries: 10000,
            max_bytes: 0,
            ttl: 0,
            policy: Policy::Lru,
        }
    }
}
struct Slot {
    negative: bool,
    record: Record,
    size: usize,
    frequency: u64,
    stamp: u64,
}
/// The value cache, split into parts with a lock each so that readers of different keys
/// rarely wait for each other (step 18.8). Each part gets an equal share of the limits, so
/// the whole never exceeds them. A small cache has one part and evicts exactly in order.
pub(crate) struct Shards {
    pub(crate) enabled: bool,
    opts: CacheOptions,
    hash: RandomState,
    shards: Vec<Mutex<Cache>>,
}
const SHARDS: usize = 16;
/// Least share of a part: values larger than a part's bytes are not cached.
const SHARD_ENTRIES: usize = 256;
const SHARD_BYTES: usize = 4 << 20;
impl Shards {
    pub(crate) fn new(config: Option<CacheOptions>) -> Self {
        let enabled = config.is_some();
        let opts = config.clone().unwrap_or_default();
        let mut parts = SHARDS.min(opts.max_entries / SHARD_ENTRIES);
        if opts.max_bytes > 0 {
            parts = parts.min(opts.max_bytes / SHARD_BYTES);
        }
        let parts = parts.max(1);
        let share = config.map(|opts| CacheOptions {
            max_entries: opts.max_entries / parts,
            max_bytes: opts.max_bytes / parts,
            ..opts
        });
        Self {
            enabled,
            opts,
            hash: RandomState::new(),
            shards: (0..parts)
                .map(|_| Mutex::new(Cache::new(share.clone())))
                .collect(),
        }
    }
    pub(crate) fn shard(&self, key: &str) -> MutexGuard<'_, Cache> {
        let i = self.hash.hash_one(key) as usize % self.shards.len();
        self.shards[i].lock().unwrap()
    }
    fn each(&self) -> impl Iterator<Item = MutexGuard<'_, Cache>> {
        self.shards.iter().map(|shard| shard.lock().unwrap())
    }
}
pub(crate) struct Cache {
    enabled: bool,
    opts: CacheOptions,
    slots: HashMap<Arc<str>, Slot>,
    /// Next victim first: by frequency, then by stamp, which is unique.
    order: BTreeMap<(u64, u64), Arc<str>>,
    bytes: usize,
    stamp: u64,
    evictions: u64,
    seen: HashMap<String, u64>,
    hits: u64,
    misses: u64,
}
impl Cache {
    pub(crate) fn new(config: Option<CacheOptions>) -> Self {
        let enabled = config.is_some();
        let mut opts = config.unwrap_or_default();
        opts.max_entries = opts.max_entries.max(1);
        Self {
            enabled,
            opts,
            slots: HashMap::new(),
            order: BTreeMap::new(),
            bytes: 0,
            stamp: 0,
            evictions: 0,
            seen: HashMap::new(),
            hits: 0,
            misses: 0,
        }
    }
    fn remove(&mut self, key: &str) -> Option<Slot> {
        let slot = self.slots.remove(key)?;
        self.order.remove(&(slot.frequency, slot.stamp));
        self.bytes -= slot.size;
        Some(slot)
    }
    fn get(&mut self, key: &str, now: u64) -> Option<Option<Record>> {
        let result = self.lookup(key, now);
        if result.is_some() {
            self.hits += 1
        } else {
            self.misses += 1
        }
        result
    }
    fn lookup(&mut self, key: &str, now: u64) -> Option<Option<Record>> {
        let slot = self.slots.get_mut(key)?;
        if slot.record.expires_at.is_some_and(|at| at <= now) {
            self.remove(key);
            return None;
        }
        let name = self.order.remove(&(slot.frequency, slot.stamp))?;
        self.stamp += 1;
        slot.stamp = self.stamp;
        if self.opts.policy == Policy::Lfu {
            slot.frequency += 1;
        }
        self.order.insert((slot.frequency, slot.stamp), name);
        Some((!slot.negative).then(|| slot.record.clone()))
    }
    fn insert(&mut self, key: &str, record: Record, now: u64) -> bool {
        self.admit(key, Some(record), now, false)
    }
    fn admit(&mut self, key: &str, record: Option<Record>, now: u64, force: bool) -> bool {
        let negative = record.is_none();
        if negative && self.opts.negative_ttl == 0 {
            return false;
        }
        let mut record = record.unwrap_or_else(|| Record {
            payload: vec![],
            expires_at: Some(now.saturating_add(self.opts.negative_ttl)),
        });
        if !self.enabled || record.expires_at.is_some_and(|at| at <= now) {
            return false;
        }
        if self.opts.second_hit
            && !force
            && !self.slots.contains_key(key)
            && self.seen.remove(key).is_none()
        {
            self.stamp += 1;
            self.seen.insert(key.into(), self.stamp);
            if self.seen.len() > self.opts.max_entries {
                let mut times: Vec<_> = self.seen.values().copied().collect();
                let mid = times.len() / 2;
                let cutoff = *times.select_nth_unstable(mid).1;
                self.seen.retain(|_, t| *t >= cutoff);
            }
            return false;
        }
        if self.opts.ttl > 0 {
            let cap = now.saturating_add(self.opts.ttl);
            record.expires_at = Some(record.expires_at.unwrap_or(cap).min(cap));
        }
        let frequency = self.remove(key).map_or(1, |s| s.frequency);
        let size = 96 + 2 * key.encode_utf16().count() + record.payload.len();
        let max = self.opts.max_bytes;
        if max > 0 && size > max {
            return false;
        }
        self.stamp += 1;
        self.bytes += size;
        let name: Arc<str> = key.into();
        self.order.insert((frequency, self.stamp), name.clone());
        self.slots.insert(
            name,
            Slot {
                negative,
                record,
                size,
                frequency,
                stamp: self.stamp,
            },
        );
        while self.slots.len() > self.opts.max_entries || (max > 0 && self.bytes > max) {
            let victim = self.order.first_key_value().unwrap().1.clone();
            self.remove(&victim);
            self.evictions += 1;
        }
        self.slots.contains_key(key)
    }
}
impl<S: Storage> Core<S> {
    pub(crate) async fn commit_batch(&self, batch: Batch) -> Result<()> {
        if ssdb_storage::staging() {
            // Inside MULTI/EXEC: staged, not written. Waiters and the cache are
            // handled when the whole transaction is committed.
            let wrote = !batch.ops().is_empty();
            self.store.write(batch, self.sync).await?;
            if wrote {
                crate::keyspace::mark_written();
            }
            return Ok(());
        }
        let touched: Vec<_> = batch
            .ops()
            .iter()
            .filter_map(|op| {
                let key = match op {
                    BatchOp::Put(k, _) | BatchOp::Delete(k) => k,
                };
                key.starts_with(b"s:").then(|| key.clone())
            })
            .collect();
        let woken = self.waiters.touched_by(&batch);
        let wrote = !batch.ops().is_empty();
        self.store.write(batch, self.sync).await?;
        if wrote {
            crate::keyspace::mark_written();
        }
        for waiter in woken {
            waiter.notify_one();
        }
        for key in touched {
            if let Ok(k) = std::str::from_utf8(&key) {
                let mut cache = self.cache.shard(k);
                cache.seen.remove(k);
                cache.remove(k);
            }
        }
        Ok(())
    }
    // Node counts logical mutations only. Index cleanup and administrative
    // flushes do not contribute to operation rates or deletion counters.
    pub(crate) async fn commit_counted(
        &self,
        batch: Batch,
        single: bool,
        rename: bool,
    ) -> Result<()> {
        let (mut writes, mut bytes, mut deletes) = (0, 0, 0);
        for op in batch.ops() {
            let key = match op {
                BatchOp::Put(k, _) | BatchOp::Delete(k) => k,
            };
            if key.starts_with(b"ttl/") || key.starts_with(b"zs:") || key.starts_with(b"config:") {
                continue;
            }
            match op {
                BatchOp::Put(_, v) => {
                    writes += 1;
                    bytes += v.len() as u64;
                }
                BatchOp::Delete(_) => deletes += 1,
            }
        }
        self.commit_batch(batch).await?;
        if rename {
            deletes = 0;
        }
        let mut m = self.metrics.local();
        if single {
            m.written(self.now(), writes, deletes, bytes)
        } else {
            m.writes += writes;
            m.deletes += deletes;
            m.bytes_written += bytes;
        }
        Ok(())
    }
    pub(crate) async fn cached_get(&self, key: &str) -> Result<Option<Value>> {
        let full = keys::storage_key("s", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        if ssdb_storage::staging() {
            // Staged writes are not in the cache: read through, and cache nothing.
            return match self.read_live_record(&full).await? {
                Some(record) => Ok(Some(decode_payload(&record.payload)?)),
                None => Ok(None),
            };
        }
        if let Some(hit) = self.cache.shard(&full).get(&full, self.now()) {
            return Ok(hit.map(|r| decode_payload(&r.payload)).transpose()?);
        }
        let Some(record) = self.read_live_record(&full).await? else {
            self.cache
                .shard(&full)
                .admit(&full, None, self.now(), false);
            return Ok(None);
        };
        self.record_read(record.payload.len());
        let value = decode_payload(&record.payload)?;
        self.cache.shard(&full).insert(&full, record, self.now());
        Ok(Some(value))
    }
}
impl<S: Storage> Core<S> {
    pub(crate) fn cache_gauges(&self) -> (usize, usize, u64) {
        self.cache.each().fold((0, 0, 0), |sum, c| {
            (sum.0 + c.slots.len(), sum.1 + c.bytes, sum.2 + c.evictions)
        })
    }
    /// Cache lookup totals before interval differencing.
    pub fn cache_counts(&self) -> (u64, u64) {
        self.cache
            .each()
            .fold((0, 0), |sum, c| (sum.0 + c.hits, sum.1 + c.misses))
    }
    /// Cache occupancy and configuration in Node field order.
    pub fn cache_stats(&self) -> Value {
        let (entries, bytes, evictions) = self.cache_gauges();
        let negative: usize = self
            .cache
            .each()
            .map(|c| c.slots.values().filter(|v| v.negative).count())
            .sum();
        let opts = &self.cache.opts;
        Value::Object(vec![
            ("enabled".into(), Value::Bool(self.cache.enabled)),
            (
                "policy".into(),
                Value::String(
                    if opts.policy == Policy::Lru {
                        "lru"
                    } else {
                        "lfu"
                    }
                    .into(),
                ),
            ),
            (
                "admission".into(),
                Value::String(
                    if opts.second_hit {
                        "second-hit"
                    } else {
                        "always"
                    }
                    .into(),
                ),
            ),
            ("entries".into(), Value::Number(entries as f64)),
            ("bytes".into(), Value::Number(bytes as f64)),
            ("maxEntries".into(), Value::Number(opts.max_entries as f64)),
            (
                "maxBytes".into(),
                if opts.max_bytes == 0 {
                    Value::Null
                } else {
                    Value::Number(opts.max_bytes as f64)
                },
            ),
            ("evictions".into(), Value::Number(evictions as f64)),
            ("negativeEntries".into(), Value::Number(negative as f64)),
        ])
    }
    /// Drop entries and admission history matching a logical prefix.
    pub fn cache_clear(&self, prefix: &str) -> usize {
        let prefix = keys::storage_key("s", prefix, None);
        let mut cleared = 0;
        for mut c in self.cache.each() {
            let keys: Vec<_> = c
                .slots
                .keys()
                .filter(|k| k.starts_with(&prefix))
                .cloned()
                .collect();
            c.seen.retain(|k, _| !k.starts_with(&prefix));
            for k in &keys {
                c.remove(k);
            }
            cleared += keys.len();
        }
        cleared
    }
    /// Warm live string keys in bounded pages, bypassing second-hit admission.
    pub async fn cache_warm(&self, prefix: &str, limit: Option<usize>) -> Result<usize> {
        if !self.cache.enabled {
            return Ok(0);
        }
        let max = limit.unwrap_or(self.cache.opts.max_entries);
        let mut range = crate::core::node_prefix_range(&keys::storage_key("s", prefix, None));
        let mut warmed = 0;
        while warmed < max {
            let rows = self
                .store
                .iter(
                    range.clone(),
                    ssdb_storage::Direction::Forward,
                    Some((max - warmed).min(256)),
                    None,
                )
                .await?;
            if rows.is_empty() {
                break;
            }
            for (k, _) in rows {
                range.start = std::ops::Bound::Excluded(k.clone());
                let Ok(key) = std::str::from_utf8(&k) else {
                    continue;
                };
                let _guard = self.locks.lock(&k).await;
                if let Some(r) = self.read_record(key).await? {
                    if self.cache.shard(key).admit(key, Some(r), self.now(), true) {
                        warmed += 1;
                    }
                }
            }
        }
        Ok(warmed)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::CoreOptions;
    use ssdb_storage::MemStorage;
    #[tokio::test]
    async fn cache_policy_and_writes() {
        for policy in [Policy::Lru, Policy::Lfu] {
            let db = Core::open(
                MemStorage::new(),
                CoreOptions {
                    cache: Some(CacheOptions {
                        policy,
                        max_entries: 2,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            for key in ["a", "b", "c"] {
                db.set(key, &Value::Number(1.), &Default::default())
                    .await
                    .unwrap();
            }
            for key in ["a", "a", "b", "c"] {
                db.get(key).await.unwrap();
            }
            {
                let c = db.cache.shard("s:a");
                assert_eq!(c.evictions, 1);
                assert_eq!(c.slots.contains_key("s:a"), policy == Policy::Lfu);
            }
            db.incr("c", 1.).await.unwrap();
            assert_eq!(db.get("c").await.unwrap(), Some(Value::Number(2.)));
            db.flushall().await.unwrap();
            assert_eq!(db.get("c").await.unwrap(), None);
        }
    }
    #[test]
    fn cache_negative_expiry() {
        let mut c = Cache::new(Some(CacheOptions {
            negative_ttl: 5,
            ..Default::default()
        }));
        c.admit("key", None, 10, false);
        assert_eq!(c.get("key", 14), Some(None));
        assert_eq!(c.get("key", 15), None);
    }
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn cache_admission_and_coalescing() {
        let db = std::sync::Arc::new(
            Core::open(
                MemStorage::new(),
                CoreOptions {
                    cache: Some(CacheOptions {
                        second_hit: true,
                        negative_ttl: 60000,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )
            .await
            .unwrap(),
        );
        for _ in 0..3 {
            assert_eq!(db.get("x").await.unwrap(), None);
        }
        assert_eq!(db.cache_counts(), (1, 2));
        db.set("x", &Value::Bool(true), &Default::default())
            .await
            .unwrap();
        let mut tasks = tokio::task::JoinSet::new();
        for _ in 0..32 {
            let db = db.clone();
            tasks.spawn(async move {
                assert_eq!(db.get("x").await.unwrap(), Some(Value::Bool(true)));
            });
        }
        while let Some(r) = tasks.join_next().await {
            r.unwrap();
        }
        assert_eq!(db.cache_counts(), (31, 4));
        assert_eq!(db.cache_clear("x"), 1);
        assert_eq!(db.cache_warm("x", Some(1)).await.unwrap(), 1);
        db.get("x").await.unwrap();
        assert_eq!(db.cache_counts(), (32, 4));
    }
    /// Many keys and threads: the total never exceeds the limits, and a reader never sees a
    /// value older than the last finished write.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn cache_shards_keep_limits_and_never_go_stale() {
        let (max_entries, max_bytes) = (4096, 16 << 20);
        let db = Arc::new(
            Core::open(
                MemStorage::new(),
                CoreOptions {
                    cache: Some(CacheOptions {
                        max_entries,
                        max_bytes,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
            )
            .await
            .unwrap(),
        );
        assert_eq!(db.cache.shards.len(), 4);
        let mut tasks = tokio::task::JoinSet::new();
        for task in 0..8 {
            let db = db.clone();
            tasks.spawn(async move {
                for i in 0..1500 {
                    let key = format!("k{task}:{i}");
                    db.set(&key, &Value::Number(i as f64), &Default::default())
                        .await
                        .unwrap();
                    db.get(&key).await.unwrap();
                }
            });
        }
        let done = Arc::new(std::sync::atomic::AtomicU64::new(0));
        for reader in 0..5 {
            let (db, done) = (db.clone(), done.clone());
            tasks.spawn(async move {
                use std::sync::atomic::Ordering::SeqCst;
                for i in 1..=2000u64 {
                    if reader == 0 {
                        db.set("hot", &Value::Number(i as f64), &Default::default())
                            .await
                            .unwrap();
                        done.store(i, SeqCst);
                    } else {
                        let least = done.load(SeqCst) as f64;
                        match db.get("hot").await.unwrap() {
                            Some(Value::Number(n)) => assert!(n >= least, "{n} < {least}"),
                            other => assert!(least == 0., "{other:?}"),
                        }
                    }
                }
            });
        }
        while let Some(r) = tasks.join_next().await {
            r.unwrap();
        }
        let (entries, bytes, evictions) = db.cache_gauges();
        assert!(entries <= max_entries && bytes <= max_bytes);
        assert!(evictions > 0);
        for shard in db.cache.each() {
            assert_eq!(shard.order.len(), shard.slots.len());
            assert_eq!(
                shard.bytes,
                shard.slots.values().map(|s| s.size).sum::<usize>()
            );
        }
    }
    #[test]
    fn cache_bounds() {
        let mut c = Cache::new(Some(CacheOptions {
            ttl: 3,
            max_bytes: 101,
            ..Default::default()
        }));
        let r = Record {
            payload: vec![1],
            expires_at: None,
        };
        assert!(c.insert("a", r.clone(), 0));
        assert!(c.insert("b", r.clone(), 0));
        assert_eq!(c.bytes, 99);
        assert!(!c.insert("abc", r, 0));
        assert!(c.get("b", 3).is_none());
        assert_eq!(c.bytes, 0);
    }
}
