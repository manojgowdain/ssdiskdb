//! Bounded string cache. The eviction index orders by frequency then access time.
use crate::{
    core::{Core, Record, Result},
    keys,
    value::{Value, decode_payload},
};
use ssdb_storage::{Batch, BatchOp, Storage};
use std::collections::{BTreeSet, HashMap};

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
pub(crate) struct Cache {
    pub(crate) enabled: bool,
    opts: CacheOptions,
    slots: HashMap<String, Slot>,
    order: BTreeSet<(u64, u64, String)>,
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
            order: BTreeSet::new(),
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
        self.order
            .remove(&(slot.frequency, slot.stamp, key.to_owned()));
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
        self.order
            .remove(&(slot.frequency, slot.stamp, key.to_owned()));
        self.stamp += 1;
        slot.stamp = self.stamp;
        if self.opts.policy == Policy::Lfu {
            slot.frequency += 1;
        }
        self.order
            .insert((slot.frequency, slot.stamp, key.to_owned()));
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
        self.order.insert((frequency, self.stamp, key.to_owned()));
        self.slots.insert(
            key.to_owned(),
            Slot {
                negative,
                record,
                size,
                frequency,
                stamp: self.stamp,
            },
        );
        while self.slots.len() > self.opts.max_entries || (max > 0 && self.bytes > max) {
            let victim = self.order.first().unwrap().2.clone();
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
        let mut cache = self.cache.lock().unwrap();
        for key in touched {
            if let Ok(k) = std::str::from_utf8(&key) {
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
        let mut m = self.metrics.lock().unwrap();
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
        if let Some(hit) = self.cache.lock().unwrap().get(&full, self.now()) {
            return Ok(hit.map(|r| decode_payload(&r.payload)).transpose()?);
        }
        let Some(record) = self.read_live_record(&full).await? else {
            self.cache
                .lock()
                .unwrap()
                .admit(&full, None, self.now(), false);
            return Ok(None);
        };
        self.record_read(record.payload.len());
        let value = decode_payload(&record.payload)?;
        self.cache.lock().unwrap().insert(&full, record, self.now());
        Ok(Some(value))
    }
}
impl<S: Storage> Core<S> {
    pub(crate) fn cache_gauges(&self) -> (usize, usize, u64) {
        let c = self.cache.lock().unwrap();
        (c.slots.len(), c.bytes, c.evictions)
    }
    /// Cache lookup totals before interval differencing.
    pub fn cache_counts(&self) -> (u64, u64) {
        let c = self.cache.lock().unwrap();
        (c.hits, c.misses)
    }
    /// Cache occupancy and configuration in Node field order.
    pub fn cache_stats(&self) -> Value {
        let c = self.cache.lock().unwrap();
        let opts = &c.opts;
        Value::Object(vec![
            ("enabled".into(), Value::Bool(c.enabled)),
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
            ("entries".into(), Value::Number(c.slots.len() as f64)),
            ("bytes".into(), Value::Number(c.bytes as f64)),
            ("maxEntries".into(), Value::Number(opts.max_entries as f64)),
            (
                "maxBytes".into(),
                if opts.max_bytes == 0 {
                    Value::Null
                } else {
                    Value::Number(opts.max_bytes as f64)
                },
            ),
            ("evictions".into(), Value::Number(c.evictions as f64)),
            (
                "negativeEntries".into(),
                Value::Number(c.slots.values().filter(|v| v.negative).count() as f64),
            ),
        ])
    }
    /// Drop entries and admission history matching a logical prefix.
    pub fn cache_clear(&self, prefix: &str) -> usize {
        let prefix = keys::storage_key("s", prefix, None);
        let mut c = self.cache.lock().unwrap();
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
        keys.len()
    }
    /// Warm live string keys in bounded pages, bypassing second-hit admission.
    pub async fn cache_warm(&self, prefix: &str, limit: Option<usize>) -> Result<usize> {
        let max = {
            let c = self.cache.lock().unwrap();
            if !c.enabled {
                return Ok(0);
            }
            limit.unwrap_or(c.opts.max_entries)
        };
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
                    if self
                        .cache
                        .lock()
                        .unwrap()
                        .admit(key, Some(r), self.now(), true)
                    {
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
                let c = db.cache.lock().unwrap();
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
