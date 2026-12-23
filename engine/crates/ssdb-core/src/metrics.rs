//! Node-compatible operation histograms, counters and Prometheus exposition.
use crate::{
    core::{Core, Result},
    js_json::number_to_string,
};
use ssdb_storage::Storage;
use std::{
    fmt::Write,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    time::Instant,
};

const N: usize = 121;
const BOUNDS: [f64; 16] = [
    0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1., 2.5, 5.,
    10.,
];
/// Quarter-octave buckets starting at one microsecond.
#[derive(Clone)]
pub struct Histogram {
    pub(crate) counts: [u64; N],
    pub(crate) count: u64,
    pub(crate) sum: f64,
    pub(crate) max: f64,
}
impl Default for Histogram {
    fn default() -> Self {
        Self {
            counts: [0; N],
            count: 0,
            sum: 0.,
            max: 0.,
        }
    }
}
fn upper(i: usize) -> f64 {
    (i as f64 / 4.).exp2() / 1000.
}
impl Histogram {
    /// Add a latency in milliseconds.
    pub fn record(&mut self, ms: f64) {
        let i = ((ms * 1000.).max(1.).log2() * 4.).ceil() as usize;
        self.counts[i.min(N - 1)] += 1;
        self.count += 1;
        self.sum += ms;
        self.max = self.max.max(ms);
    }
    fn merge(&mut self, other: &Self) {
        for (n, more) in self.counts.iter_mut().zip(other.counts) {
            *n += more;
        }
        self.count += other.count;
        self.sum += other.sum;
        self.max = self.max.max(other.max);
    }
    /// Approximate quantile, capped by the observed maximum.
    pub fn percentile(&self, q: f64) -> f64 {
        let target = ((self.count as f64 * q).ceil() as u64).max(1);
        let mut seen = 0;
        for (i, n) in self.counts.iter().enumerate() {
            seen += n;
            if seen >= target {
                return upper(i).min(self.max);
            }
        }
        self.max
    }
    fn at_most(&self, ms: f64) -> u64 {
        self.counts
            .iter()
            .enumerate()
            .take_while(|(i, _)| upper(*i) <= ms * (1. + 1e-9))
            .map(|(_, n)| n)
            .sum()
    }
}
#[derive(Default, Clone)]
pub(crate) struct Metrics {
    pub(crate) start: u64,
    pub(crate) reads: u64,
    pub(crate) writes: u64,
    pub(crate) deletes: u64,
    pub(crate) expired_keys: u64,
    pub(crate) bytes_read: u64,
    pub(crate) bytes_written: u64,
    pub(crate) cleanup_runs: u64,
    pub(crate) cleaned: u64,
    pub(crate) errors: u64,
    pub(crate) connections: u64,
    pub(crate) read_latency: Histogram,
    pub(crate) write_latency: Histogram,
    pub(crate) operations: Vec<(&'static str, Histogram, u64)>,
    pub(crate) unsupported: Vec<(String, u64)>,
    second: u64,
    prev: u64,
    current: u64,
}
/// The counters, split so that threads rarely wait for each other (step 18.8): each thread
/// writes to one part, and a reader adds the parts up.
pub(crate) struct Counters {
    start: u64,
    /// On the heap: together they are too large for the stack of a starting program.
    parts: Vec<Part>,
    connections: AtomicU64,
    unsupported: Mutex<Vec<(String, u64)>>,
}
const PARTS: usize = 16;
/// On its own cache line, so that two parts never share one.
#[repr(align(128))]
#[derive(Default)]
struct Part(Mutex<Metrics>);

impl Counters {
    pub(crate) fn new(start: u64) -> Self {
        Self {
            start,
            parts: (0..PARTS).map(|_| Part::default()).collect(),
            connections: Default::default(),
            unsupported: Default::default(),
        }
    }
    /// This thread's part, for adding to it.
    pub(crate) fn local(&self) -> MutexGuard<'_, Metrics> {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        thread_local! {static PART: usize = NEXT.fetch_add(1, Ordering::Relaxed) % PARTS;}
        self.parts[PART.with(|i| *i)].0.lock().unwrap()
    }
    /// The sum of every part, with the operations in name order.
    pub(crate) fn total(&self) -> Metrics {
        let mut total = Metrics {
            start: self.start,
            connections: self.connections.load(Ordering::Relaxed),
            unsupported: self.unsupported.lock().unwrap().clone(),
            ..Default::default()
        };
        for part in &self.parts {
            total.merge(&part.0.lock().unwrap());
        }
        total.operations.sort_by_key(|r| r.0);
        total
    }
}
impl Metrics {
    fn merge(&mut self, other: &Self) {
        self.reads += other.reads;
        self.writes += other.writes;
        self.deletes += other.deletes;
        self.expired_keys += other.expired_keys;
        self.bytes_read += other.bytes_read;
        self.bytes_written += other.bytes_written;
        self.cleanup_runs += other.cleanup_runs;
        self.cleaned += other.cleaned;
        self.errors += other.errors;
        self.read_latency.merge(&other.read_latency);
        self.write_latency.merge(&other.write_latency);
        for (name, histogram, errors) in &other.operations {
            let i = self.position(name);
            self.operations[i].1.merge(histogram);
            self.operations[i].2 += errors;
        }
        // Bring both to the later of the two seconds, then add.
        let second = self.second.max(other.second);
        let at = |m: &Self| match second - m.second {
            0 => (m.prev, m.current),
            1 => (m.current, 0),
            _ => (0, 0),
        };
        let ((prev, current), (more_prev, more_current)) = (at(self), at(other));
        (self.second, self.prev, self.current) = (second, prev + more_prev, current + more_current);
    }
    fn position(&mut self, name: &'static str) -> usize {
        self.operations
            .iter()
            .position(|r| r.0 == name)
            .unwrap_or_else(|| {
                self.operations.push((name, Histogram::default(), 0));
                self.operations.len() - 1
            })
    }
    fn tick(&mut self, now: u64, n: u64) {
        let sec = now / 1000;
        if sec != self.second {
            self.prev = if sec == self.second + 1 {
                self.current
            } else {
                0
            };
            self.second = sec;
            self.current = 0;
        }
        self.current += n;
    }
    pub(crate) fn rate(&self, now: u64) -> u64 {
        match (now / 1000).checked_sub(self.second) {
            Some(0) => self.current.max(self.prev),
            Some(1) => self.current,
            _ => 0,
        }
    }
    pub(crate) fn cleanup(&mut self, n: u64) {
        self.cleanup_runs += 1;
        self.cleaned += n;
    }
    pub(crate) fn written(&mut self, now: u64, w: u64, d: u64, b: u64) {
        self.writes += w;
        self.deletes += d;
        self.bytes_written += b;
        self.tick(now, w + d);
    }
    fn operation(&mut self, name: &'static str, read: bool, ms: f64, failed: bool) {
        let i = self.position(name);
        let (_, h, errors) = &mut self.operations[i];
        h.record(ms);
        if read {
            self.read_latency.record(ms)
        } else {
            self.write_latency.record(ms)
        }
        if failed {
            self.errors += 1;
            *errors += 1;
        }
    }
}
tokio::task_local! {static MEASURING: ();}
fn escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
}
impl<S: Storage> Core<S> {
    pub(crate) async fn measure<T>(
        &self,
        (name, read): (&'static str, bool),
        op: impl Future<Output = Result<T>>,
    ) -> Result<T> {
        if MEASURING.try_with(|_| ()).is_ok() {
            return op.await;
        }
        let start = Instant::now();
        let permit = (!read).then(|| self.maintenance.try_read());
        let result = match self.write_block_reason().filter(|_| !read) {
            None if matches!(permit, Some(Err(_))) => Err(crate::core::CoreError::ReadOnly(
                "restoring or importing data".into(),
            )),
            Some(reason) => Err(crate::core::CoreError::ReadOnly(reason)),
            None => MEASURING.scope((), op).await,
        };
        let elapsed = start.elapsed().as_secs_f64() * 1000.;
        self.metrics
            .local()
            .operation(name, read, elapsed, result.is_err());
        result
    }
    pub(crate) fn record_read(&self, len: usize) {
        let mut m = self.metrics.local();
        m.reads += 1;
        m.bytes_read += len as u64;
        m.tick(self.now(), 1);
    }
    /// Record an open RESP connection.
    pub fn connection_opened(&self) {
        self.metrics.connections.fetch_add(1, Ordering::Relaxed);
    }
    /// Record a closed RESP connection.
    pub fn connection_closed(&self) {
        self.metrics.connections.fetch_sub(1, Ordering::Relaxed);
    }
    /// Count at most 256 distinct unsupported RESP command names.
    pub fn record_unsupported_command(&self, name: &str) {
        let mut unsupported = self.metrics.unsupported.lock().unwrap();
        if let Some((_, n)) = unsupported.iter_mut().find(|(k, _)| k == name) {
            *n += 1;
        } else if unsupported.len() < 256 {
            unsupported.push((name.into(), 1));
        }
    }
    /// Monotonic operation buckets for computing interval quantiles.
    pub fn latency_buckets(&self) -> [u64; N] {
        let m = self.metrics.total();
        std::array::from_fn(|i| m.read_latency.counts[i] + m.write_latency.counts[i])
    }
    /// Render a snapshot without holding the metrics lock during formatting.
    pub fn prometheus(&self, usage: Option<u64>, free: Option<u64>, read_only: bool) -> String {
        let m = self.metrics.total();
        let (hits, misses) = self.cache_counts();
        let ratio = number_to_string(hits as f64 / (hits + misses).max(1) as f64);
        let (entries, bytes, evictions) = self.cache_gauges();
        let mut out = String::new();
        macro_rules! metric {
            ($kind:expr,$name:expr,$help:expr,$v:expr) => {
                writeln!(
                    out,
                    "# HELP {0} {1}\n# TYPE {0} {2}\n{0} {3}",
                    $name, $help, $kind, $v
                )
                .unwrap()
            };
        }
        metric!(
            "counter",
            "ssdiskdb_reads_total",
            "Records read from storage.",
            m.reads
        );
        metric!(
            "counter",
            "ssdiskdb_writes_total",
            "Records written to storage.",
            m.writes
        );
        metric!(
            "counter",
            "ssdiskdb_deletes_total",
            "Records deleted.",
            m.deletes
        );
        metric!(
            "counter",
            "ssdiskdb_expired_keys_total",
            "Records removed because their TTL passed.",
            m.expired_keys
        );
        metric!(
            "counter",
            "ssdiskdb_cache_hits_total",
            "Reads answered by the in-memory cache.",
            hits
        );
        metric!(
            "counter",
            "ssdiskdb_cache_misses_total",
            "Cache lookups that went to storage.",
            misses
        );
        metric!(
            "counter",
            "ssdiskdb_read_bytes_total",
            "Payload bytes read.",
            m.bytes_read
        );
        metric!(
            "counter",
            "ssdiskdb_written_bytes_total",
            "Encoded bytes written.",
            m.bytes_written
        );
        metric!(
            "counter",
            "ssdiskdb_ttl_cleanup_runs_total",
            "Background TTL cleanup passes.",
            m.cleanup_runs
        );
        metric!(
            "counter",
            "ssdiskdb_ttl_cleanup_deleted_total",
            "Records deleted by the background TTL cleanup.",
            m.cleaned
        );
        metric!(
            "counter",
            "ssdiskdb_errors_total",
            "Operations that failed.",
            m.errors
        );
        metric!(
            "gauge",
            "ssdiskdb_active_connections",
            "Open RESP connections.",
            m.connections
        );
        metric!(
            "gauge",
            "ssdiskdb_cache_hit_ratio",
            "Cache hits / lookups since start.",
            ratio
        );
        metric!(
            "gauge",
            "ssdiskdb_cache_entries",
            "Entries in the in-memory cache.",
            entries
        );
        metric!(
            "gauge",
            "ssdiskdb_cache_bytes",
            "Approximate bytes held by the in-memory cache.",
            bytes
        );
        metric!(
            "counter",
            "ssdiskdb_cache_evictions_total",
            "Cache entries evicted.",
            evictions
        );
        if let Some(value) = usage {
            metric!(
                "gauge",
                "ssdiskdb_disk_usage_bytes",
                "Bytes used by the database folder.",
                value
            );
        }
        if let Some(value) = free {
            metric!(
                "gauge",
                "ssdiskdb_disk_free_bytes",
                "Free bytes on the database volume.",
                value
            );
        }
        metric!(
            "gauge",
            "ssdiskdb_read_only",
            "1 when the database rejects writes.",
            u8::from(read_only)
        );
        let duration = "ssdiskdb_operation_duration_seconds";
        writeln!(
            out,
            "# HELP {duration} Operation latency.\n# TYPE {duration} histogram"
        )
        .unwrap();
        for (name, h, _) in &m.operations {
            let label = format!("operation=\"{}\"", escape(name));
            for b in BOUNDS {
                writeln!(
                    out,
                    "{duration}_bucket{{{label},le=\"{b}\"}} {}",
                    h.at_most(b * 1000.)
                )
                .unwrap();
            }
            writeln!(out, "{duration}_bucket{{{label},le=\"+Inf\"}} {}", h.count).unwrap();
            writeln!(
                out,
                "{duration}_sum{{{label}}} {}",
                number_to_string(h.sum / 1000.)
            )
            .unwrap();
            writeln!(out, "{duration}_count{{{label}}} {}", h.count).unwrap();
        }
        let cmd = "ssdiskdb_resp_unsupported_commands_total";
        writeln!(out,"# HELP {cmd} Redis commands received over RESP that SSDiskDB does not implement.\n# TYPE {cmd} counter").unwrap();
        for (name, n) in &m.unsupported {
            writeln!(out, "{cmd}{{command=\"{}\"}} {n}", escape(name)).unwrap();
        }
        let errors = "ssdiskdb_operation_errors_total";
        writeln!(
            out,
            "# HELP {errors} Failed operations by name.\n# TYPE {errors} counter"
        )
        .unwrap();
        for (name, _, n) in &m.operations {
            writeln!(out, "{errors}{{operation=\"{}\"}} {n}", escape(name)).unwrap();
        }
        out
    }
}

#[tokio::test]
async fn metrics_node_text() {
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    {
        let mut m = db.metrics.local();
        for ms in [0.0005, 0.1, 0.25, 1., 2., 250., 10000.] {
            m.operation("get", true, ms, false);
        }
        m.operation("set", false, 3., true);
        m.written(1000, 1, 1, 8);
        m.cleanup(2);
        m.expired_keys += 1;
        assert_eq!(m.rate(2000), 2);
        assert_eq!(m.rate(3000), 0);
        assert_eq!(m.read_latency.percentile(0.5), 1.024);
        assert_eq!(m.read_latency.percentile(0.99), 10000.);
    }
    db.record_read(5);
    db.record_unsupported_command("X\"\\\n");
    assert_eq!(
        db.prometheus(Some(9), Some(77), false),
        include_str!("../tests/golden/metrics.txt").replace("\r\n", "\n")
    );
}
#[tokio::test]
async fn metrics_outer_only() {
    let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
        .await
        .unwrap();
    db.incrby("counter", 1.).await.unwrap();
    assert!(db.incrby("counter", 0.5).await.is_err());
    assert_eq!(db.latency_buckets().iter().sum::<u64>(), 2);
    let m = db.metrics.total();
    assert_eq!(m.operations.len(), 1);
    assert_eq!(m.operations[0].0, "incrby");
    assert_eq!(m.errors, 1);
}
/// Parts written by different threads add up, also the rate of the current second.
#[test]
fn metrics_parts_add_up() {
    let counters = Counters::new(7);
    std::thread::scope(|scope| {
        for i in 0..2 * PARTS as u64 {
            let counters = &counters;
            scope.spawn(move || {
                let mut m = counters.local();
                m.operation("get", true, 1., i == 0);
                m.written(1000 + i, 1, 0, 8);
            });
        }
    });
    counters.local().written(2000, 1, 0, 8);
    let total = counters.total();
    let threads = 2 * PARTS as u64;
    assert_eq!((total.start, total.errors), (7, 1));
    assert_eq!(
        (total.writes, total.bytes_written),
        (threads + 1, 8 * threads + 8)
    );
    assert_eq!(total.operations.len(), 1);
    assert_eq!(total.operations[0].1.count, threads);
    assert_eq!(total.rate(2000), threads);
    assert_eq!(total.rate(3000), 1);
    assert_eq!(total.rate(4000), 0);
}
