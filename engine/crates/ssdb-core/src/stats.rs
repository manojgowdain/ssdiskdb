//! Monitoring snapshots and bounded storage usage scans.
use crate::{
    codec::decode_record,
    core::{Core, CoreError, Result},
    keys,
    metrics::Histogram,
    value::Value,
};
use Value::{Array, Bool, Number, Object, String as Text};
use ssdb_storage::{Direction, KeyRange, Storage};
use std::{collections::HashMap, path::Path, time::Instant};
macro_rules! obj{($($name:literal:$value:expr),* $(,)?)=>{Object(vec![$(($name.into(),$value)),*])}}
fn n(x: u64) -> Value {
    Number(x as f64)
}
fn ms(x: f64) -> Value {
    Number((x * 1000.).round() / 1000.)
}
fn add(v: &mut Value, k: &str, x: Value) {
    if let Object(fields) = v {
        fields.push((k.into(), x))
    }
}
impl Histogram {
    fn summary(&self) -> Value {
        obj!("count":n(self.count),"meanMs":ms(self.sum/self.count.max(1) as f64),"p50Ms":ms(self.percentile(0.5)),"p95Ms":ms(self.percentile(0.95)),"p99Ms":ms(self.percentile(0.99)),"maxMs":ms(self.max))
    }
}
fn volume(path: &Path) -> Option<(u64, u64)> {
    Some((
        fs2::available_space(path).ok()?,
        fs2::total_space(path).ok()?,
    ))
}
fn files(path: &Path) -> std::io::Result<[u64; 5]> {
    let mut sizes = [0; 5];
    for file in std::fs::read_dir(path)?.flatten() {
        let Ok(meta) = file.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = file.file_name();
        let name = name.to_string_lossy();
        let base = ["-wal", "-shm", "-journal"]
            .iter()
            .find_map(|s| name.strip_suffix(s))
            .unwrap_or(&name);
        let i = if name.ends_with(".ldb") || name.ends_with(".sst") {
            1
        } else if name.ends_with(".log") {
            2
        } else if [".sqlite", ".sqlite3", ".db"]
            .iter()
            .any(|s| base.ends_with(s))
        {
            3
        } else {
            4
        };
        sizes[0] += meta.len();
        sizes[i] += meta.len();
    }
    Ok(sizes)
}
pub(crate) fn error(e: impl ToString) -> CoreError {
    CoreError::Storage(ssdb_storage::Error::new(
        ssdb_storage::ErrorKind::Other,
        e.to_string(),
    ))
}
impl<S: Storage> Core<S> {
    /// Snapshot counters and latency summaries, sorted by operation name.
    #[ssdb_macros::operation(("stats",true))]
    pub async fn stats(&self) -> Result<Value> {
        let mut m = self.metrics.lock().unwrap().clone();
        let now = self.now();
        let rate = m.rate(now);
        let (hits, misses) = self.cache_counts();
        let (checks, refused) = self.rate_totals();
        let ps = self.pubsub_stats();
        m.operations.sort_by_key(|r| r.0.to_lowercase());
        m.unsupported.sort_by_key(|r| r.0.to_lowercase());
        let ops = Object(
            m.operations
                .into_iter()
                .map(|(name, h, errors)| {
                    let mut v = h.summary();
                    add(&mut v, "errors", n(errors));
                    (name.into(), v)
                })
                .collect(),
        );
        Ok(
            obj!("reads":n(m.reads),"writes":n(m.writes),"deletes":n(m.deletes),"expiredKeys":n(m.expired_keys),"cacheHits":n(hits),"cacheMisses":n(misses),"operationsPerSecond":n(rate),"activeConnections":n(m.connections),"bytesRead":n(m.bytes_read),"bytesWritten":n(m.bytes_written),"ttlCleanupRuns":n(m.cleanup_runs),"ttlCleanupKeysDeleted":n(m.cleaned),"errors":n(m.errors),"readLatency":m.read_latency.summary(),"writeLatency":m.write_latency.summary(),"operations":ops,"uptimeMs":n(now.saturating_sub(m.start)),"unsupportedCommands":Object(m.unsupported.into_iter().map(|(k,c)|(k,n(c))).collect()),"rateLimits":obj!("checks":n(checks),"refused":n(refused)),"pubSub":obj!("published":n(ps.published),"delivered":n(ps.delivered),"slowConsumers":n(ps.slow_consumers),"subscriptions":n(ps.subscriptions),"requests":n(ps.requests),"requestTimeouts":n(ps.request_timeouts))),
        )
    }
    async fn disk_files(&self) -> Result<[u64; 5]> {
        let Some(path) = self.storage_path.clone() else {
            return Ok([0; 5]);
        };
        tokio::task::spawn_blocking(move || files(&path))
            .await
            .map_err(error)?
            .map_err(error)
    }
    /// Probe storage, available disk space and the background expiry worker.
    #[ssdb_macros::operation(("health",true))]
    pub async fn health(&self) -> Result<Value> {
        let start = Instant::now();
        let probe = self.store.get(b"config:format:health-probe".to_vec()).await;
        let ok = probe.is_ok();
        let storage = match probe {
            Ok(_) => obj!("ok":Bool(true),"latencyMs":ms(start.elapsed().as_secs_f64()*1000.)),
            Err(e) => obj!("ok":Bool(false),"error":Text(e.to_string())),
        };
        let vol = self.storage_path.as_deref().and_then(volume);
        let enough = vol.is_none_or(|(free, _)| free >= self.min_free_bytes);
        let mut disk = obj!("ok":Bool(enough));
        if let Some((free, total)) = vol {
            add(&mut disk, "freeBytes", n(free));
            add(&mut disk, "totalBytes", n(total));
        }
        add(&mut disk, "minFreeBytes", n(self.min_free_bytes));
        let running = self.sweepers.load(std::sync::atomic::Ordering::Relaxed) > 0;
        let status = if !ok {
            "error"
        } else if !enough || !running {
            "degraded"
        } else {
            "ok"
        };
        Ok(
            obj!("status":Text(status.into()),"checks":obj!("storage":storage,"disk":disk,"ttl":obj!("ok":Bool(running)),"writable":match self.write_block_reason(){Some(r)=>obj!("ok":Bool(false),"reason":Text(r)),None=>obj!("ok":Bool(true))})),
        )
    }
    /// Database overview. Counting keys requires an explicit scan.
    #[ssdb_macros::operation(("info",true))]
    pub async fn info(&self, count_keys: bool) -> Result<Value> {
        let mut report = obj!();
        let mut disk = obj!();
        let mut level = obj!();
        if let Some(path) = &self.storage_path {
            add(&mut report, "storagePath", Text(path.display().to_string()));
            add(&mut disk, "usageBytes", n(self.disk_files().await?[0]));
            if let Some((free, total)) = volume(path) {
                add(&mut disk, "freeBytes", n(free));
                add(&mut disk, "totalBytes", n(total));
            }
        }
        add(
            &mut report,
            "durability",
            Text(if self.sync { "sync" } else { "async" }.into()),
        );
        let reason = self.write_block_reason();
        add(&mut report, "readOnly", Bool(reason.is_some()));
        if let Some(r) = reason {
            add(&mut report, "readOnlyReason", Text(r));
        }
        add(
            &mut report,
            "uptimeMs",
            n(self
                .now()
                .saturating_sub(self.metrics.lock().unwrap().start)),
        );
        add(&mut report, "disk", disk);
        add(&mut report, "cache", self.cache_stats());
        add(&mut report, "stats", self.stats().await?);
        if count_keys {
            add(&mut report, "keys", n(self.dbsize().await? as u64));
        }
        if let Some(memory) = self
            .store
            .property("leveldb.approximate-memory-usage".into())
            .await
            .and_then(|s| s.parse().ok())
        {
            add(&mut level, "approximateMemoryUsage", n(memory));
        }
        let mut counts = vec![];
        for i in 0..7 {
            let Some(count) = self
                .store
                .property(format!("leveldb.num-files-at-level{i}"))
                .await
                .and_then(|s| s.parse().ok())
            else {
                break;
            };
            counts.push(n(count));
        }
        if !counts.is_empty() {
            add(&mut level, "filesPerLevel", Array(counts));
        }
        if let Some(stats) = self.store.property("leveldb.stats".into()).await {
            add(&mut level, "compactionStats", Text(stats));
        }
        add(&mut report, "leveldb", level);
        Ok(report)
    }
    /// Exposition with disk gauges where available.
    #[ssdb_macros::operation(("metricsText",true))]
    pub async fn metrics_text(&self) -> Result<String> {
        let usage = if self.storage_path.is_some() {
            Some(self.disk_files().await?[0])
        } else {
            None
        };
        Ok(self.prometheus(
            usage,
            self.storage_path.as_deref().and_then(volume).map(|v| v.0),
            self.write_block_reason().is_some(),
        ))
    }
}

struct Group {
    key: String,
    namespace: String,
    kind: &'static str,
    records: u64,
    bytes: u64,
}
fn totals(groups: &[Group], by_type: bool) -> Value {
    let mut sums: HashMap<&str, [u64; 3]> = HashMap::new();
    let mut order = vec![];
    for g in groups {
        let name = if by_type { g.kind } else { &g.namespace };
        let item = sums.entry(name).or_insert_with(|| {
            order.push(name);
            [0; 3]
        });
        item[0] += 1;
        item[1] += g.records;
        item[2] += g.bytes;
    }
    Object(
        order
            .into_iter()
            .map(|k| {
                let [count, records, bytes] = sums[k];
                (
                    k.into(),
                    obj!("keys":n(count),"records":n(records),"bytes":n(bytes)),
                )
            })
            .collect(),
    )
}
impl<S: Storage> Core<S> {
    /// Scan a consistent snapshot in pages. Defaults to 200,000 records and ten largest keys.
    #[ssdb_macros::operation(("usage",true))]
    pub async fn usage(&self, max_records: Option<u64>, top: Option<usize>) -> Result<Value> {
        let limit = max_records.unwrap_or(200000);
        let top = top.unwrap_or(10);
        if limit == 0 || limit > 9007199254740991 || top == 0 || top as u64 > 9007199254740991 {
            let name = if limit == 0 || limit > 9007199254740991 {
                "maxRecords"
            } else {
                "top"
            };
            return Err(CoreError::Range(format!(
                "{name} must be a positive integer"
            )));
        }
        let now = self.now();
        let snapshot = self.store.snapshot().await?;
        let mut range = KeyRange::all();
        let mut ids = HashMap::new();
        let mut groups = Vec::new();
        let mut expiry = [0; 5];
        let (mut exact, mut records, mut logical, mut index) = (true, 0, 0, 0);
        'scan: loop {
            let rows = self
                .store
                .iter(
                    range.clone(),
                    Direction::Forward,
                    Some(512),
                    Some(snapshot.clone()),
                )
                .await?;
            let Some((last, _)) = rows.last() else { break };
            range.start = std::ops::Bound::Excluded(last.clone());
            for (key, raw) in rows {
                let size = (key.len() + raw.len()) as u64;
                let Ok(full) = std::str::from_utf8(&key) else {
                    continue;
                };
                if keys::is_derived_key(full) {
                    index += size;
                    continue;
                }
                let Some(p) = keys::parse_storage_key(full) else {
                    continue;
                };
                let at = decode_record(&raw).expires_at;
                if at.is_some_and(|t| t <= now) {
                    continue;
                }
                if records >= limit {
                    exact = false;
                    break 'scan;
                }
                records += 1;
                logical += size;
                expiry[match at.map(|t| t - now) {
                    Some(0..=3600000) => 0,
                    Some(3600001..=86400000) => 1,
                    Some(86400001..=604800000) => 2,
                    Some(_) => 3,
                    None => 4,
                }] += 1;
                let i = *ids
                    .entry((p.kind, p.name))
                    .or_insert_with_key(|(kind, name)| {
                        let name = keys::split_namespace(name);
                        groups.push(Group {
                            key: name.key,
                            namespace: name.server,
                            kind: keys::kind_type_name(kind).unwrap_or("unknown"),
                            records: 0,
                            bytes: 0,
                        });
                        groups.len() - 1
                    });
                groups[i].records += 1;
                groups[i].bytes += size;
            }
        }
        let types = totals(&groups, true);
        let namespaces = totals(&groups, false);
        groups.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.key.cmp(&b.key)));
        let largest=groups.iter().take(top).map(|g|obj!("key":Text(g.key.clone()),"namespace":Text(g.namespace.clone()),"type":Text(g.kind.into()),"records":n(g.records),"bytes":n(g.bytes))).collect();
        let [total, data, log, config, other] = self.disk_files().await?;
        Ok(
            obj!("exact":Bool(exact),"keys":n(groups.len() as u64),"records":n(records),"logicalBytes":n(logical),"indexBytes":n(index),"types":types,"namespaces":namespaces,"largest":Array(largest),"expiry":obj!("withinHour":n(expiry[0]),"withinDay":n(expiry[1]),"withinWeek":n(expiry[2]),"later":n(expiry[3]),"never":n(expiry[4])),"disk":obj!("totalBytes":n(total),"dataBytes":n(data),"logBytes":n(log),"configBytes":n(config),"otherBytes":n(other))),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn field<'a>(v: &'a Value, key: &str) -> &'a Value {
        let Object(fields) = v else { panic!() };
        &fields.iter().find(|f| f.0 == key).unwrap().1
    }
    #[tokio::test]
    async fn stats_live() {
        let db = std::sync::Arc::new(
            Core::open(ssdb_storage::MemStorage::new(), Default::default())
                .await
                .unwrap(),
        );
        db.set(
            "x",
            &n(4),
            &crate::core::SetOptions {
                ttl: Some(60000.),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        db.get("x").await.unwrap();
        let stats = db.stats().await.unwrap();
        for key in ["reads", "writes"] {
            assert_eq!(field(&stats, key), &n(1));
        }
        assert_eq!(field(field(&stats, "readLatency"), "count"), &n(1));
        assert_eq!(field(&db.info(true).await.unwrap(), "keys"), &n(1));
        assert_eq!(
            field(&db.health().await.unwrap(), "status"),
            &Text("degraded".into())
        );
        let worker = db.start_sweeper(60000, 100);
        assert_eq!(
            field(&db.health().await.unwrap(), "status"),
            &Text("ok".into())
        );
        worker.stop().await;
        db.set("client:ns:y", &n(1), &Default::default())
            .await
            .unwrap();
        let u = db.usage(None, None).await.unwrap();
        assert_eq!(field(&u, "keys"), &n(2));
        assert_eq!(field(field(&u, "expiry"), "withinHour"), &n(1));
        assert_eq!(
            field(field(field(&u, "namespaces"), "ns"), "records"),
            &n(1)
        );
        assert_eq!(
            field(&db.usage(Some(1), None).await.unwrap(), "exact"),
            &Bool(false)
        );
        assert!(db.usage(None, Some(0)).await.is_err());
        assert!(
            db.metrics_text()
                .await
                .unwrap()
                .contains("ssdiskdb_reads_total 1")
        );
    }
}
