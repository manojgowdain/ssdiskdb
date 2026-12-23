//! `Core`: the data model on a [`Storage`], the Rust form of 0.5's `DatabaseCore`
//! (`legacy/node-0.x/core/index.ts`): the record layer, `get`, `set`, `del`, `exists` (5.6) and the TTL
//! operations (5.7), the TTL sweeper (5.8), string operations (5.9), key operations (5.10);
//! the other operations come in the next steps of
//! phase 5.
//!
//! Every record is `codec` envelope + `value` payload under a `keys` storage key. A write
//! takes the key's lock ([`KeyLocks`]); a TTL write also puts `ttl/<expiresAt>/<key>`, and a
//! sorted-set member also puts its `zs:` index row, in the same batch. An expired record is
//! deleted (with its index rows) by the first locked read that finds it.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use ssdb_storage::{AsyncStorage, Batch, Direction, Entry, KeyRange, Storage};

use crate::codec::{DecodedRecord, decode_record, encode_record};
use crate::js_json;
use crate::keys::{self, DATA_PREFIXES};
use crate::locks::KeyLocks;
use crate::value::{LegacyEncryptedValue, Value, decode_payload, encode_payload};

/// The time source, in ms since the epoch (tests pass a fixed clock).
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// The system clock.
pub fn system_clock() -> Clock {
    Arc::new(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis() as u64)
    })
}

/// Marker of the 0.4 field-key format (written by 0.5 on every folder it opens).
pub const FIELD_KEYS_MARKER: &str = "config:format:field_keys_v2";
/// Marker of the 0.5 sorted-set score index.
pub const ZSET_INDEX_MARKER: &str = "config:format:zset_index_v1";

/// How often 0.5's TTL sweeper runs (`DEFAULT_INTERVAL` in `legacy/node-0.x/core/ttl.ts`), in ms.
pub const DEFAULT_SWEEP_INTERVAL_MS: u64 = 1000;
/// How many `ttl/` rows one sweep looks at, at most (`DEFAULT_BATCH`).
pub const DEFAULT_SWEEP_BATCH: usize = 500;

/// What one sweep did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SweepStats {
    /// `ttl/` rows looked at.
    pub processed: usize,
    /// Expired records deleted.
    pub deleted: usize,
}

/// The background sweeper of [`Core::start_sweeper`]. [`stop`](Self::stop) ends it after the
/// pass in progress; dropping the handle aborts it (each pass writes whole batches only).
#[derive(Debug)]
pub struct SweeperHandle {
    stop: Arc<tokio::sync::Notify>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl SweeperHandle {
    /// Stops the sweeper and waits for the pass in progress, if any.
    pub async fn stop(mut self) {
        self.stop.notify_one();
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}

impl Drop for SweeperHandle {
    fn drop(&mut self) {
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

/// Reads `ttl/<expiresAt>/<full key>` (`parseIndexKey` in `legacy/node-0.x/core/ttl.ts`).
fn parse_ttl_index_key(index_key: &str) -> Option<(u64, &str)> {
    let rest = index_key.strip_prefix("ttl/")?;
    let (at, full_key) = rest.split_once('/')?;
    // parseInt: leading digits count, the rest is ignored.
    let digits = at.len() - at.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    let at = at[..digits].parse().ok()?;
    (!full_key.is_empty()).then_some((at, full_key))
}

/// 0.5's error for a counter amount or stored value that is not a safe integer.
pub const NOT_AN_INTEGER: &str = "ERR value is not an integer or out of range";
/// 0.5's error for an operation on a key of another type.
pub const WRONGTYPE: &str = "WRONGTYPE Operation against a non-string key";
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

pub(crate) fn is_safe_integer(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0 && n.abs() <= MAX_SAFE_INTEGER
}

/// `assertSafeInteger`: a counter amount (NaN stands for anything that is not a number).
pub(crate) fn assert_safe_integer(n: f64) -> Result<f64> {
    if is_safe_integer(n) {
        Ok(n)
    } else {
        Err(CoreError::Type(NOT_AN_INTEGER.into()))
    }
}

/// `storedInteger`: a stored counter, an integer number or a string of digits.
pub(crate) fn stored_integer(v: &Value) -> Result<f64> {
    let n = match v {
        Value::Number(n) => *n,
        Value::String(s) => {
            let digits = s.strip_prefix(['-', '+']).unwrap_or(s);
            if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
                return Err(CoreError::Type(NOT_AN_INTEGER.into()));
            }
            s.parse()
                .map_err(|_| CoreError::Type(NOT_AN_INTEGER.into()))?
        }
        _ => f64::NAN,
    };
    assert_safe_integer(n)
}

/// A `keys` glob as 0.5 matches it (`globToRegExp`): `*` is any run and `?` one UTF-16 code
/// unit, neither matching a line terminator (`\n`, `\r`, U+2028, U+2029, as `.` in a
/// JavaScript regex); every other character is literal.
pub fn glob_matches(pattern: &str, name: &str) -> bool {
    fn any(u: u16) -> bool {
        !matches!(u, 0x0a | 0x0d | 0x2028 | 0x2029)
    }
    let p: Vec<u16> = pattern.encode_utf16().collect();
    let n: Vec<u16> = name.encode_utf16().collect();
    // Iterative matcher with one backtrack point per `*`, like a greedy regex. A `*` may only
    // stretch over units that `any` accepts, so a skipped terminator ends that `*`.
    let (mut pi, mut ni) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while ni < n.len() {
        if pi < p.len() && p[pi] == u16::from(b'*') {
            star = Some((pi, ni));
            pi += 1;
        } else if pi < p.len()
            && ((p[pi] == u16::from(b'?') && any(n[ni]))
                || (p[pi] != u16::from(b'?') && p[pi] == n[ni]))
        {
            pi += 1;
            ni += 1;
        } else if let Some((sp, sn)) = star.filter(|&(_, sn)| any(n[sn])) {
            pi = sp + 1;
            ni = sn + 1;
            star = Some((sp, sn + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == u16::from(b'*'))
}

/// Resource limits accepted by the Node-compatible core.
#[derive(Debug, Clone, Copy)]
pub struct DatabaseLimits {
    /// Exclusive upper bound for bit offsets, from 1 to 2^32.
    pub max_bit_offset: f64,
}

impl Default for DatabaseLimits {
    fn default() -> Self {
        Self {
            max_bit_offset: 67_108_864.0,
        } // 8 MiB of bitmap data
    }
}

/// Options of [Core::open].
#[derive(Clone)]
pub struct CoreOptions {
    /// Reject client writes from startup.
    pub read_only: bool,
    /// Wait for WAL synchronization on every batch.
    pub sync: bool,
    /// Folder for disk reporting when using a persistent store.
    pub storage_path: Option<std::path::PathBuf>,
    /// Free space threshold in bytes.
    pub min_free_bytes: u64,
    /// Opt in to string record caching.
    pub cache: Option<crate::cache::CacheOptions>,
    /// The time source.
    pub clock: Clock,
    /// Limits validated before the store is initialized.
    pub limits: DatabaseLimits,
}

impl Default for CoreOptions {
    fn default() -> Self {
        Self {
            storage_path: None,
            min_free_bytes: 256 << 20,
            read_only: false,
            sync: false,
            cache: None,
            clock: system_clock(),
            limits: DatabaseLimits::default(),
        }
    }
}

impl std::fmt::Debug for CoreOptions {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CoreOptions").finish_non_exhaustive()
    }
}

/// An error of a `Core` operation, named like the JavaScript error 0.5 throws.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreError {
    /// Client write refused by the engine.
    ReadOnly(String),
    /// The API key's scopes do not allow this (step 13.2).
    Forbidden(String),
    /// The API key's request limit is reached (step 13.4): retry after these ms.
    Limited(u64),
    /// Local transaction failure.
    Transaction(&'static str),
    /// `TypeError` in 0.5: a bad argument or a wrong type (`ERR syntax error`, `WRONGTYPE ...`).
    Type(String),
    /// `RangeError` in 0.5: a number out of range.
    Range(String),
    /// JSON syntax errors from parsing an operation argument.
    Syntax(String),
    /// A value written by the removed encryption feature.
    LegacyEncrypted,
    /// The storage failed.
    Storage(ssdb_storage::Error),
}

impl CoreError {
    /// The JavaScript error name 0.5 uses.
    pub fn name(&self) -> &'static str {
        match self {
            Self::Type(_) => "TypeError",
            Self::Range(_) => "RangeError",
            Self::Syntax(_) => "SyntaxError",
            Self::LegacyEncrypted => "LegacyEncryptedValueError",
            Self::ReadOnly(_) => "ReadOnlyError",
            Self::Forbidden(_) => "PermissionError",
            Self::Limited(_) => "RateLimitError",
            Self::Transaction(_) | Self::Storage(_) => "Error",
        }
    }

    /// The message.
    pub fn message(&self) -> String {
        match self {
            Self::ReadOnly(reason) => format!("READONLY Write rejected: {reason}"),
            Self::Forbidden(reason) => format!("NOPERM {reason}"),
            Self::Limited(ms) => {
                format!("the request limit of this API key is reached: retry in {ms} ms")
            }
            Self::Transaction(m) => m.to_string(),
            Self::Type(m) | Self::Range(m) | Self::Syntax(m) => m.clone(),
            Self::LegacyEncrypted => LegacyEncryptedValue.to_string(),
            Self::Storage(e) => e.message().to_string(),
        }
    }
}

impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

impl std::error::Error for CoreError {}

impl From<ssdb_storage::Error> for CoreError {
    fn from(e: ssdb_storage::Error) -> Self {
        Self::Storage(e)
    }
}

impl From<LegacyEncryptedValue> for CoreError {
    fn from(_: LegacyEncryptedValue) -> Self {
        Self::LegacyEncrypted
    }
}

/// Result of a `Core` operation.
pub type Result<T> = std::result::Result<T, CoreError>;

/// Options of [`Core::set`] (0.5 `SetOptions`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SetOptions {
    /// Expire after this many milliseconds.
    pub ttl: Option<f64>,
    /// Only write when the key does not exist.
    pub nx: bool,
    /// Only write when the key exists.
    pub xx: bool,
    /// Keep the current expiry.
    pub keep_ttl: bool,
    /// Return the previous value instead of 1 / 0.
    pub get: bool,
}

/// Options of [`Core::del`] (0.5 `DelOptions`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DelOptions {
    /// Only this type of the key (`string`, `hash`, ...); every type when `None`.
    pub r#type: Option<String>,
}

/// A record read back: payload and expiry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    /// The payload (see [`crate::value`]).
    pub payload: Vec<u8>,
    /// Expiry in ms since the epoch.
    pub expires_at: Option<u64>,
}

/// The data model on a store.
pub struct Core<S: Storage> {
    pub(crate) store: AsyncStorage<S>,
    pub(crate) locks: KeyLocks,
    /// `notify-keyspace-events` flags (step 12.7).
    pub(crate) keyspace_flags: std::sync::atomic::AtomicU32,
    clock: Clock,
    pub(crate) max_bit_offset: u64,
    pub(crate) cache: std::sync::Mutex<crate::cache::Cache>,
    pub(crate) storage_path: Option<std::path::PathBuf>,
    pub(crate) maintenance: tokio::sync::RwLock<()>,
    pub(crate) sync: bool,
    pub(crate) read_only: std::sync::RwLock<Option<String>>,
    pub(crate) min_free_bytes: u64,
    pub(crate) sweepers: std::sync::atomic::AtomicUsize,
    pub(crate) metrics: std::sync::Mutex<crate::metrics::Metrics>,
    pub(crate) broker: crate::pubsub::Broker,
    pub(crate) waiters: std::sync::Arc<crate::blocking::Waiters>,
    pub(crate) rate_limits: std::sync::Mutex<crate::rate_limit::Activity>,
}

impl<S: Storage> std::fmt::Debug for Core<S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Core").finish_non_exhaustive()
    }
}

/// The range 0.5 lists for "every record under `prefix`": `prefix` to `prefix` + U+FFFF,
/// inclusive. **0.5 bug, kept for parity:** in bytewise order a record whose next character
/// is above U+FFFF (4-byte UTF-8, `F0`...) sorts after the bound and is not listed.
pub(crate) fn node_prefix_range(prefix: &str) -> KeyRange {
    let mut end = prefix.as_bytes().to_vec();
    end.extend_from_slice("\u{FFFF}".as_bytes());
    KeyRange {
        start: std::ops::Bound::Included(prefix.as_bytes().to_vec()),
        end: std::ops::Bound::Included(end),
    }
}

/// The sorted-set index row a member record implies, if any (`zsetCompanionKeys`).
pub fn zset_companion_keys(full_key: &str, payload: &[u8]) -> Vec<String> {
    if !full_key.starts_with("z:") {
        return Vec::new();
    }
    let Some(keys::ParsedStorageKey {
        name,
        field: Some(member),
        ..
    }) = keys::parse_storage_key(full_key)
    else {
        return Vec::new();
    };
    match decode_payload(payload) {
        Ok(Value::Number(score)) if score.is_finite() => {
            vec![keys::zset_index_key(&name, score, &member)]
        }
        _ => Vec::new(),
    }
}

/// The kinds with one record per field or member.
const FIELD_KINDS: [&str; 2] = ["h", "z"];
/// How many fields of a hash or sorted set a whole-key operation reads and writes at a time.
const FIELD_PAGE: usize = 512;

fn is_field_kind(kind: &str) -> bool {
    FIELD_KINDS.contains(&kind)
}

fn live_at(record: &DecodedRecord<'_>, now: u64) -> bool {
    record.expires_at.is_none_or(|at| at > now)
}

impl<S: Storage> Core<S> {
    /// Opens the data model on `storage`. A store with no record at all is a new 0.5
    /// database and gets the two format markers, as 0.5 writes them on first open.
    pub async fn open(storage: S, options: CoreOptions) -> Result<Self> {
        let max = options.limits.max_bit_offset;
        if !is_safe_integer(max) || !(1.0..=4_294_967_296.0).contains(&max) {
            return Err(CoreError::Range(
                "limits.maxBitOffset must be an integer from 1 to 2^32".into(),
            ));
        }
        let core = Self {
            max_bit_offset: max as u64,
            cache: std::sync::Mutex::new(crate::cache::Cache::new(options.cache)),
            storage_path: storage
                .directory()
                .map(std::path::Path::to_owned)
                .or(options.storage_path),
            maintenance: Default::default(),
            sync: options.sync,
            read_only: std::sync::RwLock::new(
                options
                    .read_only
                    .then(|| "the database was opened read-only".into()),
            ),
            min_free_bytes: options.min_free_bytes,
            sweepers: Default::default(),
            metrics: std::sync::Mutex::new(crate::metrics::Metrics::new((options.clock)())),
            broker: Default::default(),
            waiters: Default::default(),
            rate_limits: Default::default(),
            store: AsyncStorage::new(storage),
            locks: KeyLocks::default(),
            keyspace_flags: Default::default(),
            clock: options.clock,
        };
        let any = core
            .store
            .iter(KeyRange::all(), Direction::Forward, Some(1), None)
            .await?;
        core.check_format(!any.is_empty()).await?;
        if any.is_empty() {
            let now = (core.clock)().to_string();
            let mut batch = Batch::new();
            batch
                .put(FIELD_KEYS_MARKER, now.as_bytes())
                .put(ZSET_INDEX_MARKER, now.as_bytes());
            core.store.write(batch, core.sync).await?;
        }
        Ok(core)
    }

    /// The store.
    pub fn storage(&self) -> &AsyncStorage<S> {
        &self.store
    }

    /// The current time of the core's clock, in ms.
    pub fn now(&self) -> u64 {
        (self.clock)()
    }

    // --- record layer -------------------------------------------------------------------

    /// Reads a record, expired or not.
    pub async fn read_record(&self, full_key: &str) -> Result<Option<Record>> {
        Ok(self
            .store
            .get(full_key.as_bytes().to_vec())
            .await?
            .map(|raw| {
                let d = decode_record(&raw);
                Record {
                    payload: d.payload.to_vec(),
                    expires_at: d.expires_at,
                }
            }))
    }

    /// Reads a live record; an expired one is deleted with its index rows. Call inside the
    /// key's lock.
    pub async fn read_live_record(&self, full_key: &str) -> Result<Option<Record>> {
        let Some(record) = self.read_record(full_key).await? else {
            return Ok(None);
        };
        match record.expires_at {
            Some(at) if at <= self.now() => {
                let mut batch = Batch::new();
                batch
                    .delete(full_key)
                    .delete(keys::ttl_index_key(at as i64, full_key));
                for companion in zset_companion_keys(full_key, &record.payload) {
                    batch.delete(companion);
                }
                self.commit_batch(batch).await?;
                self.metrics.lock().unwrap().expired_keys += 1;
                self.notify_expired(full_key);
                Ok(None)
            }
            _ => Ok(Some(record)),
        }
    }

    /// Publishes an `expired` keyspace event for the logical key of a record.
    fn notify_expired(&self, full_key: &str) {
        if let Some(parsed) = keys::parse_storage_key(full_key) {
            self.notify_keyspace(crate::keyspace::EXPIRED, "expired", &parsed.name);
        }
    }

    /// True if the record exists and has not expired. Never deletes, so it needs no lock.
    pub(crate) async fn has_live_record(&self, full_key: &str) -> Result<bool> {
        let now = self.now();
        Ok(self
            .read_record(full_key)
            .await?
            .is_some_and(|r| r.expires_at.is_none_or(|at| at > now)))
    }

    /// Writes a record; call inside the key's lock. `previous_expires_at` lets the old TTL
    /// index row go in the same batch. Sorted-set members also replace their index row, so
    /// this reads the previous record for them. Like 0.5, a write with no TTL on either side
    /// is a plain put, so an old TTL row left by a TTL-less overwrite stays (the sweeper
    /// checks the record before it deletes anything).
    pub async fn write_record(
        &self,
        full_key: &str,
        payload: &[u8],
        expires_at: Option<u64>,
        mut previous_expires_at: Option<u64>,
    ) -> Result<()> {
        let encoded = encode_record(payload, expires_at);
        let indexed = full_key.starts_with("z:");
        let mut previous_companions = Vec::new();
        if indexed {
            if let Some(previous) = self.read_record(full_key).await? {
                previous_companions = zset_companion_keys(full_key, &previous.payload);
                previous_expires_at = previous_expires_at.or(previous.expires_at);
            }
        }
        let mut batch = Batch::new();
        if let Some(prev) = previous_expires_at {
            batch.delete(keys::ttl_index_key(prev as i64, full_key));
        }
        for companion in previous_companions {
            batch.delete(companion);
        }
        batch.put(full_key, encoded);
        if let Some(at) = expires_at {
            batch.put(keys::ttl_index_key(at as i64, full_key), Vec::new());
        }
        for companion in zset_companion_keys(full_key, payload) {
            batch.put(companion, encode_record(&[], expires_at));
        }
        self.commit_counted(batch, true, false).await?;
        Ok(())
    }

    /// Deletes a live record with its index rows; 1 if it was there. Call inside the lock.
    pub async fn remove_live_record(&self, full_key: &str) -> Result<u32> {
        let Some(record) = self.read_live_record(full_key).await? else {
            return Ok(0);
        };
        let mut batch = Batch::new();
        batch.delete(full_key);
        if let Some(at) = record.expires_at {
            batch.delete(keys::ttl_index_key(at as i64, full_key));
        }
        for companion in zset_companion_keys(full_key, &record.payload) {
            batch.delete(companion);
        }
        self.commit_counted(batch, true, false).await?;
        Ok(1)
    }

    /// The one-record kinds among `kinds`: their storage keys under `key` and the values.
    async fn single_records(
        &self,
        key: &str,
        kinds: &[&str],
    ) -> Result<(Vec<Vec<u8>>, Vec<Option<Vec<u8>>>)> {
        let full_keys: Vec<Vec<u8>> = kinds
            .iter()
            .filter(|kind| !is_field_kind(kind))
            .map(|kind| keys::storage_key(kind, key, None).into_bytes())
            .collect();
        let values = self.store.multi_get(full_keys.clone()).await?;
        Ok((full_keys, values))
    }

    /// Looks at the fields of a hash or sorted set until `look` answers. Reads one snapshot
    /// in pages that start small, so an early answer costs little.
    async fn first_field<T>(
        &self,
        key: &str,
        kind: &str,
        mut look: impl FnMut(&DecodedRecord<'_>) -> Option<T>,
    ) -> Result<Option<T>> {
        let snapshot = self.store.snapshot().await?;
        let mut range = node_prefix_range(&keys::storage_key(kind, key, None));
        let mut page = 16;
        loop {
            let rows = self
                .store
                .iter(
                    range.clone(),
                    Direction::Forward,
                    Some(page),
                    Some(snapshot.clone()),
                )
                .await?;
            if let Some(found) = rows.iter().find_map(|(_, raw)| look(&decode_record(raw))) {
                return Ok(Some(found));
            }
            match rows.into_iter().nth(page - 1) {
                Some((last, _)) => range.start = std::ops::Bound::Excluded(last),
                None => return Ok(None),
            }
            page = (page * 4).min(FIELD_PAGE);
        }
    }

    /// Changes every live record of the logical key `key` under the locks of all its records,
    /// which are held until the last write: `change` adds the writes of one record to the
    /// batch and says whether it changed it. Expired records are deleted. A large hash or
    /// sorted set is read and written a page at a time. Returns how many records changed.
    async fn change_records(
        &self,
        key: &str,
        kinds: &[&str],
        mut change: impl FnMut(&str, &DecodedRecord<'_>, &mut Batch) -> bool,
    ) -> Result<u32> {
        let fields: Vec<KeyRange> = kinds
            .iter()
            .filter(|kind| is_field_kind(kind))
            .map(|kind| node_prefix_range(&keys::storage_key(kind, key, None)))
            .collect();
        let mut shards: Vec<usize> = kinds
            .iter()
            .filter(|kind| !is_field_kind(kind))
            .map(|kind| {
                self.locks
                    .shard_of(keys::storage_key(kind, key, None).as_bytes())
            })
            .collect();
        for range in &fields {
            let mut range = range.clone();
            loop {
                let rows = self.fields_page(&range).await?;
                shards.extend(rows.iter().map(|(k, _)| self.locks.shard_of(k)));
                shards.sort_unstable();
                shards.dedup();
                match rows.into_iter().nth(FIELD_PAGE - 1) {
                    Some((last, _)) => range.start = std::ops::Bound::Excluded(last),
                    None => break,
                }
            }
        }
        let _guard = self.locks.lock_shards(shards.clone()).await;
        let (full_keys, values) = self.single_records(key, kinds).await?;
        let rows = full_keys
            .into_iter()
            .zip(values)
            .filter_map(|(k, v)| v.map(|v| (k, v)))
            .collect::<Vec<_>>();
        let mut changed = self.change_page(&rows, &mut change).await?;
        for mut range in fields {
            loop {
                let mut rows = self.fields_page(&range).await?;
                let next = rows.get(FIELD_PAGE - 1).map(|(last, _)| last.clone());
                // A field added since the first look is newer than this operation, and its
                // lock may not be held.
                rows.retain(|(k, _)| shards.binary_search(&self.locks.shard_of(k)).is_ok());
                changed += self.change_page(&rows, &mut change).await?;
                match next {
                    Some(last) => range.start = std::ops::Bound::Excluded(last),
                    None => break,
                }
            }
        }
        Ok(changed)
    }

    async fn fields_page(&self, range: &KeyRange) -> Result<Vec<Entry>> {
        Ok(self
            .store
            .iter(range.clone(), Direction::Forward, Some(FIELD_PAGE), None)
            .await?)
    }

    /// One page of [`change_records`](Self::change_records).
    async fn change_page(
        &self,
        rows: &[Entry],
        change: &mut impl FnMut(&str, &DecodedRecord<'_>, &mut Batch) -> bool,
    ) -> Result<u32> {
        let now = self.now();
        let (mut batch, mut expired, mut gone) = (Batch::new(), Batch::new(), Vec::new());
        let mut changed = 0;
        for (key, raw) in rows {
            let Ok(full) = std::str::from_utf8(key) else {
                continue;
            };
            let record = decode_record(raw);
            match record.expires_at {
                Some(at) if at <= now => {
                    expired
                        .delete(full)
                        .delete(keys::ttl_index_key(at as i64, full));
                    for companion in zset_companion_keys(full, record.payload) {
                        expired.delete(companion);
                    }
                    gone.push(full);
                }
                _ => changed += u32::from(change(full, &record, &mut batch)),
            }
        }
        if !gone.is_empty() {
            self.commit_batch(expired).await?;
            self.metrics.lock().unwrap().expired_keys += gone.len() as u64;
            for full in gone {
                self.notify_expired(full);
            }
        }
        if !batch.is_empty() {
            self.commit_counted(batch, true, false).await?;
        }
        Ok(changed)
    }

    /// Every storage key that can hold part of the logical key `key`: the one record of each
    /// single-record kind (whether or not it exists) and every field of a hash or sorted set.
    async fn storage_keys_of(&self, key: &str, kinds: &[&str]) -> Result<Vec<String>> {
        let mut out = Vec::new();
        for &kind in kinds {
            if is_field_kind(kind) {
                let prefix = keys::storage_key(kind, key, None);
                for (k, _) in self
                    .store
                    .iter(node_prefix_range(&prefix), Direction::Forward, None, None)
                    .await?
                {
                    out.push(String::from_utf8_lossy(&k).into_owned());
                }
            } else {
                out.push(keys::storage_key(kind, key, None));
            }
        }
        Ok(out)
    }

    /// The kinds a `DelOptions.type` selects: every kind when it is `None`.
    pub(crate) fn kinds_of_type(r#type: Option<&str>) -> Result<Vec<&'static str>> {
        let Some(t) = r#type else {
            return Ok(DATA_PREFIXES.to_vec());
        };
        DATA_PREFIXES
            .iter()
            .find(|&&p| keys::kind_type_name(p) == Some(t))
            .map(|&p| vec![p])
            .ok_or_else(|| {
                let mut quoted = String::new();
                js_json::write_string(&mut quoted, t);
                let names: Vec<&str> = DATA_PREFIXES
                    .iter()
                    .filter_map(|&p| keys::kind_type_name(p))
                    .collect();
                CoreError::Type(format!(
                    "Unknown key type {quoted}; expected one of {}",
                    names.join(", ")
                ))
            })
    }

    /// `validateTtl`: the absolute expiry of a TTL in ms.
    pub(crate) fn validate_ttl(&self, ttl: f64) -> Result<u64> {
        if !ttl.is_finite() || ttl < 0.0 {
            return Err(CoreError::Range(
                "TTL must be a finite non-negative number of milliseconds".into(),
            ));
        }
        let at = (self.now() as f64 + ttl).floor();
        if at > 9_007_199_254_740_991.0 {
            return Err(CoreError::Range(
                "TTL exceeds the supported timestamp range".into(),
            ));
        }
        Ok(at as u64)
    }

    // --- operations ---------------------------------------------------------------------

    /// `get`: the string value of `key`, or `None`.
    #[ssdb_macros::operation(("get", true))]
    pub async fn get(&self, key: &str) -> Result<Option<Value>> {
        if self.cache.lock().unwrap().enabled {
            return self.cached_get(key).await;
        }
        let full = keys::storage_key("s", key, None);
        let Some(record) = self.read_record(&full).await? else {
            return Ok(None);
        };
        if record.expires_at.is_some_and(|at| at <= self.now()) {
            let _guard = self.locks.lock(full.as_bytes()).await;
            return match self.read_live_record(&full).await? {
                Some(live) => Ok(Some(decode_payload(&live.payload)?)),
                None => Ok(None),
            };
        }
        self.record_read(record.payload.len());
        Ok(Some(decode_payload(&record.payload)?))
    }

    /// `set`: writes a string key. 1, or 0 when `nx` / `xx` stopped the write; with `get`,
    /// the previous value (`Undefined` if none) either way.
    #[ssdb_macros::operation(("set", false))]
    pub async fn set(&self, key: &str, value: &Value, options: &SetOptions) -> Result<Value> {
        let SetOptions {
            ttl,
            nx,
            xx,
            keep_ttl,
            get,
        } = *options;
        if (nx && xx) || (keep_ttl && ttl.is_some()) {
            return Err(CoreError::Type("ERR syntax error".into()));
        }
        let full = keys::storage_key("s", key, None);
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        let payload = encode_payload(value);
        let _guard = self.locks.lock(full.as_bytes()).await;
        if !nx && !xx && !keep_ttl && !get {
            self.write_record(&full, &payload, expires_at, None).await?;
            return Ok(Value::Number(1.0));
        }
        let record = self.read_live_record(&full).await?;
        let previous = match (&record, get) {
            (Some(r), true) => decode_payload(&r.payload)?,
            _ => Value::Undefined,
        };
        if (nx && record.is_some()) || (xx && record.is_none()) {
            return Ok(if get { previous } else { Value::Number(0.0) });
        }
        let current = record.as_ref().and_then(|r| r.expires_at);
        self.write_record(
            &full,
            &payload,
            if keep_ttl { current } else { expires_at },
            current,
        )
        .await?;
        Ok(if get { previous } else { Value::Number(1.0) })
    }

    /// `del`: deletes the logical key whatever its type (or only `options.type`); 1 if
    /// anything live was removed.
    #[ssdb_macros::operation(("del", false))]
    pub async fn del(&self, key: &str, options: &DelOptions) -> Result<u32> {
        let kinds = Self::kinds_of_type(options.r#type.as_deref())?;
        let removed = self
            .change_records(key, &kinds, |full, record, batch| {
                batch.delete(full);
                if let Some(at) = record.expires_at {
                    batch.delete(keys::ttl_index_key(at as i64, full));
                }
                for companion in zset_companion_keys(full, record.payload) {
                    batch.delete(companion);
                }
                true
            })
            .await?;
        // A deleted stream takes its consumer groups with it (Redis DEL).
        if kinds.contains(&"x") {
            self.drop_stream_groups(key).await?;
        }
        Ok(u32::from(removed > 0))
    }

    /// Alias for del with its own operation counters.
    #[ssdb_macros::operation(("unlink",false))]
    pub async fn unlink(&self, key: &str, options: &DelOptions) -> Result<u32> {
        self.del(key, options).await
    }

    /// `type`: the type name of the key (`string`, `hash`, ...), or `none`.
    #[ssdb_macros::operation(("type", true))]
    pub async fn key_type(&self, key: &str) -> Result<&'static str> {
        let now = self.now();
        for kind in DATA_PREFIXES {
            let live = if is_field_kind(kind) {
                // Stops at the first live field.
                self.first_field(key, kind, |r| live_at(r, now).then_some(()))
                    .await?
                    .is_some()
            } else {
                self.has_live_record(&keys::storage_key(kind, key, None))
                    .await?
            };
            if live {
                return Ok(keys::kind_type_name(kind).expect("a data prefix"));
            }
        }
        Ok("none")
    }

    /// `ttl` / `pttl`: milliseconds until the key is gone (until its last record expires);
    /// -1 if any part never expires, -2 if the key does not exist.
    #[ssdb_macros::operation(("ttl", true))]
    pub async fn ttl(&self, key: &str) -> Result<i64> {
        let now = self.now();
        let mut remaining = -2i64;
        // Some(()): a live record without an expiry, so nothing else matters.
        let mut look = |record: &DecodedRecord<'_>| match record.expires_at {
            None => Some(()),
            Some(at) => {
                if at > now {
                    remaining = remaining.max((at - now) as i64);
                }
                None
            }
        };
        let (_, values) = self.single_records(key, &DATA_PREFIXES).await?;
        if values
            .iter()
            .flatten()
            .any(|raw| look(&decode_record(raw)).is_some())
        {
            return Ok(-1);
        }
        for kind in FIELD_KINDS {
            if self.first_field(key, kind, &mut look).await?.is_some() {
                return Ok(-1);
            }
        }
        Ok(remaining)
    }

    /// `pttl`: the same as [`ttl`](Self::ttl) (both are in milliseconds in 0.5).
    #[ssdb_macros::operation(("pttl", true))]
    pub async fn pttl(&self, key: &str) -> Result<i64> {
        self.ttl(key).await
    }

    /// Gives every live record of `key` the expiry `expires_at`, or with `None` removes it.
    /// Returns how many records changed.
    async fn set_key_expiry(&self, key: &str, expires_at: Option<u64>) -> Result<u32> {
        self.change_records(key, &DATA_PREFIXES, |full, record, batch| {
            if expires_at.is_none() && record.expires_at.is_none() {
                return false;
            }
            if let Some(previous) = record.expires_at {
                batch.delete(keys::ttl_index_key(previous as i64, full));
            }
            batch.put(full, encode_record(record.payload, expires_at));
            if let Some(at) = expires_at {
                batch.put(keys::ttl_index_key(at as i64, full), Vec::new());
            }
            for companion in zset_companion_keys(full, record.payload) {
                batch.put(companion, encode_record(&[], expires_at));
            }
            true
        })
        .await
    }

    /// `expire` / `pexpire`: expires the whole key, of any type, after `ttl` ms. False if it
    /// does not exist.
    #[ssdb_macros::operation(("expire", false))]
    pub async fn expire(&self, key: &str, ttl: f64) -> Result<bool> {
        let at = self.validate_ttl(ttl)?;
        Ok(self.set_key_expiry(key, Some(at)).await? > 0)
    }

    /// `pexpire`: the same as [`expire`](Self::expire).
    #[ssdb_macros::operation(("pexpire", false))]
    pub async fn pexpire(&self, key: &str, ttl: f64) -> Result<bool> {
        self.expire(key, ttl).await
    }

    /// `expireat`: expires the key at `timestamp_ms`; a time already past deletes it.
    #[ssdb_macros::operation(("expireat", false))]
    pub async fn expireat(&self, key: &str, timestamp_ms: f64) -> Result<bool> {
        if !timestamp_ms.is_finite()
            || timestamp_ms.fract() != 0.0
            || timestamp_ms.abs() > 9_007_199_254_740_991.0
        {
            return Err(CoreError::Range(
                "Expiration timestamp must be a safe integer".into(),
            ));
        }
        let now = self.now() as f64;
        if timestamp_ms <= now {
            return Ok(self.del(key, &DelOptions::default()).await? > 0);
        }
        self.expire(key, timestamp_ms - now).await
    }

    /// `persist`: removes the expiry of every part of the key. True if any part had one.
    #[ssdb_macros::operation(("persist", false))]
    pub async fn persist(&self, key: &str) -> Result<bool> {
        Ok(self.set_key_expiry(key, None).await? > 0)
    }

    /// One pass of the TTL sweeper (`runCleanup` in `legacy/node-0.x/core/ttl.ts`): looks at up to
    /// `batch_size` due `ttl/` rows, oldest first. Under the key's lock, a record whose expiry
    /// is still the row's is deleted with its `zs:` row; the `ttl/` row goes either way (a
    /// stale row, left by an overwrite or a moved expiry, deletes nothing else). Like 0.5,
    /// a failure on one row skips it; the next pass retries.
    pub async fn sweep_expired(&self, batch_size: usize) -> Result<SweepStats> {
        let now = self.now();
        let (gte, lte) = keys::ttl_index_range(now);
        let range = KeyRange {
            start: std::ops::Bound::Included(gte.into_bytes()),
            end: std::ops::Bound::Included(lte.into_bytes()),
        };
        let rows = self
            .store
            .iter(range, Direction::Forward, Some(batch_size.max(1)), None)
            .await?;
        let mut stats = SweepStats::default();
        for (raw_index_key, _) in rows {
            stats.processed += 1;
            let index_key = String::from_utf8_lossy(&raw_index_key).into_owned();
            let Some((at, full_key)) = parse_ttl_index_key(&index_key) else {
                continue;
            };
            if at > now {
                break;
            }
            if let Ok(true) = self.sweep_row(&raw_index_key, at, full_key).await {
                stats.deleted += 1;
            }
        }
        self.metrics.lock().unwrap().cleanup(stats.deleted as u64);
        Ok(stats)
    }

    async fn sweep_row(&self, index_key: &[u8], at: u64, full_key: &str) -> Result<bool> {
        let _guard = self.locks.lock(full_key.as_bytes()).await;
        let record = self.read_record(full_key).await?;
        let mut batch = Batch::new();
        let expired = matches!(&record, Some(r) if r.expires_at == Some(at)) && at <= self.now();
        if expired {
            batch.delete(full_key);
            for companion in zset_companion_keys(full_key, &record.expect("checked").payload) {
                batch.delete(companion);
            }
        }
        batch.delete(index_key.to_vec());
        self.commit_batch(batch).await?;
        if expired {
            self.notify_expired(full_key);
        }
        Ok(expired)
    }

    /// Starts the background sweeper: a pass of [`sweep_expired`](Self::sweep_expired) every
    /// `interval_ms` after the previous one ends (0.5: 1000 ms, batches of 500).
    pub fn start_sweeper(self: &Arc<Self>, interval_ms: u64, batch_size: usize) -> SweeperHandle {
        let stop = Arc::new(tokio::sync::Notify::new());
        let (core, signal) = (Arc::clone(self), Arc::clone(&stop));
        struct Running<'a>(&'a std::sync::atomic::AtomicUsize);
        impl Drop for Running<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
            }
        }
        self.sweepers
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let task = tokio::spawn(async move {
            let _running = Running(&core.sweepers);
            loop {
                tokio::select! {
                    () = tokio::time::sleep(std::time::Duration::from_millis(interval_ms)) => {}
                    () = signal.notified() => break,
                }
                // Best effort, as in 0.5: a failed pass is retried by the next one.
                let _ = core.sweep_expired(batch_size).await;
            }
        });
        SweeperHandle {
            stop,
            task: Some(task),
        }
    }

    /// `setnx`: writes the string key only if it does not exist; 1 if written.
    #[ssdb_macros::operation(("setnx", false))]
    pub async fn setnx(&self, key: &str, value: &Value, ttl: Option<f64>) -> Result<u32> {
        let full = keys::storage_key("s", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        if self.read_live_record(&full).await?.is_some() {
            return Ok(0);
        }
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        self.write_record(&full, &encode_payload(value), expires_at, None)
            .await?;
        Ok(1)
    }

    /// `getset`: writes the string key and returns its previous value (`Undefined` if none).
    /// The expiry becomes `ttl` (none when `None`).
    #[ssdb_macros::operation(("getset", false))]
    pub async fn getset(&self, key: &str, value: &Value, ttl: Option<f64>) -> Result<Value> {
        let full = keys::storage_key("s", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let previous = match &record {
            Some(r) => decode_payload(&r.payload)?,
            None => Value::Undefined,
        };
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        self.write_record(
            &full,
            &encode_payload(value),
            expires_at,
            record.and_then(|r| r.expires_at),
        )
        .await?;
        Ok(previous)
    }

    /// `append`: appends a string to the string key (missing counts as ""), keeping its expiry.
    /// Returns the new length in UTF-8 bytes.
    #[ssdb_macros::operation(("append", false))]
    pub async fn append(&self, key: &str, value: &Value) -> Result<usize> {
        let units = |v: &Value| match v {
            Value::String(s) => Some(s.encode_utf16().collect::<Vec<_>>()),
            Value::Utf16(u) => Some(u.clone()),
            _ => None,
        };
        let suffix =
            units(value).ok_or_else(|| CoreError::Type("APPEND value must be a string".into()))?;
        let full = keys::storage_key("s", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let mut next = match &record {
            Some(r) => units(&decode_payload(&r.payload)?)
                .ok_or_else(|| CoreError::Type(WRONGTYPE.into()))?,
            None => Vec::new(),
        };
        next.extend(suffix);
        let len = String::from_utf16_lossy(&next).len();
        let next = Value::from_js(crate::js_json::JsValue::from_utf16(next));
        let expires_at = record.and_then(|r| r.expires_at);
        self.write_record(&full, &encode_payload(&next), expires_at, None)
            .await?;
        Ok(len)
    }

    /// `strlen`: the length of the string value in UTF-8 bytes; 0 if missing.
    #[ssdb_macros::operation(("strlen", true))]
    pub async fn strlen(&self, key: &str) -> Result<usize> {
        match self.get(key).await? {
            None => Ok(0),
            Some(Value::String(s)) => Ok(s.len()),
            Some(Value::Utf16(u)) => Ok(String::from_utf16_lossy(&u).len()),
            Some(_) => Err(CoreError::Type(WRONGTYPE.into())),
        }
    }

    /// `incr` / `incrby`: adds `num` to an integer counter (missing counts as 0), keeping its
    /// expiry. Non-integer amounts or stored values and results beyond the safe integer range
    /// are errors and leave the value unchanged. Numbers are JavaScript doubles, as in 0.5.
    #[ssdb_macros::operation(("incr", false))]
    pub async fn incr(&self, key: &str, num: f64) -> Result<f64> {
        assert_safe_integer(num)?;
        let full = keys::storage_key("s", key, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let current = match &record {
            Some(r) => stored_integer(&decode_payload(&r.payload)?)?,
            None => 0.0,
        };
        let next = current + num;
        if !is_safe_integer(next) {
            return Err(CoreError::Range(
                "ERR increment or decrement would overflow".into(),
            ));
        }
        self.write_record(
            &full,
            &encode_payload(&Value::Number(next)),
            record.and_then(|r| r.expires_at),
            None,
        )
        .await?;
        Ok(next)
    }

    /// `incrby`: the same as [`incr`](Self::incr).
    #[ssdb_macros::operation(("incrby", false))]
    pub async fn incrby(&self, key: &str, num: f64) -> Result<f64> {
        self.incr(key, assert_safe_integer(num)?).await
    }

    /// `decr` / `decrby`: subtracts `num`.
    #[ssdb_macros::operation(("decr", false))]
    pub async fn decr(&self, key: &str, num: f64) -> Result<f64> {
        self.incr(key, -assert_safe_integer(num)?).await
    }

    /// `decrby`: the same as [`decr`](Self::decr).
    #[ssdb_macros::operation(("decrby", false))]
    pub async fn decrby(&self, key: &str, num: f64) -> Result<f64> {
        self.decr(key, num).await
    }

    /// `rename`: moves the key, every type of it, to `new_key`, keeping expiries. Whatever
    /// `new_key` held is deleted first, as with Redis RENAME. `ERR no such key` (a RangeError
    /// in 0.5) if nothing live is there.
    #[ssdb_macros::operation(("rename", false))]
    pub async fn rename(&self, key: &str, new_key: &str) -> Result<()> {
        self.transfer_key(key, new_key, true, true)
            .await
            .map(|_| ())
    }

    /// Snapshot live records for optimistic RESP WATCH validation.
    pub async fn fingerprint(&self, key: &str) -> Result<Vec<(String, Record)>> {
        let mut records = Vec::new();
        for full in self.storage_keys_of(key, &DATA_PREFIXES).await? {
            if let Some(record) = self.read_live_record(&full).await? {
                records.push((full, record));
            }
        }
        Ok(records)
    }

    /// Modify one list while preserving its format and expiry.
    #[ssdb_macros::operation(("listEdit",false))]
    pub async fn edit_list<T>(
        &self,
        name: &str,
        edit: impl FnOnce(&mut Vec<Value>) -> Result<T>,
    ) -> Result<T> {
        self.edit_array("l", name, edit).await
    }

    /// Edit stream entries atomically, preserving the record envelope and expiry.
    #[ssdb_macros::operation(("streamEdit",false))]
    pub async fn edit_stream<T>(
        &self,
        name: &str,
        edit: impl FnOnce(&mut Vec<Value>) -> Result<T>,
    ) -> Result<T> {
        self.edit_array("x", name, edit).await
    }

    async fn edit_array<T>(
        &self,
        kind: &str,
        name: &str,
        edit: impl FnOnce(&mut Vec<Value>) -> Result<T>,
    ) -> Result<T> {
        let full = keys::storage_key(kind, name, None);
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let mut values = match record.as_ref() {
            Some(r) => match crate::value::decode_payload(&r.payload)? {
                Value::Array(a) => a,
                _ => {
                    return Err(CoreError::Type(
                        "WRONGTYPE Operation against a non-array collection".into(),
                    ));
                }
            },
            None => vec![],
        };
        let before = values.clone();
        let result = edit(&mut values)?;
        if values == before {
            return Ok(result);
        }
        if values.is_empty() {
            self.remove_live_record(&full).await?;
        } else {
            self.write_record(
                &full,
                &crate::value::encode_payload(&Value::Array(values)),
                record.as_ref().and_then(|r| r.expires_at),
                None,
            )
            .await?;
        }
        Ok(result)
    }

    /// Copy a logical key with all its data and expirations intact.
    #[ssdb_macros::operation(("copy",false))]
    pub async fn copy_key(&self, key: &str, new_key: &str, replace: bool) -> Result<bool> {
        self.transfer_key(key, new_key, false, replace).await
    }

    async fn transfer_key(
        &self,
        key: &str,
        new_key: &str,
        moving: bool,
        replace: bool,
    ) -> Result<bool> {
        if key == new_key {
            return if moving {
                Ok(true)
            } else {
                Err(CoreError::Type(
                    "source and destination objects are the same".into(),
                ))
            };
        }
        let sources = self.storage_keys_of(key, &DATA_PREFIXES).await?;
        let destinations = self.storage_keys_of(new_key, &DATA_PREFIXES).await?;
        let target = |full: &str| {
            let p = keys::parse_storage_key(full).expect("a data key");
            keys::storage_key(&p.kind, new_key, p.field.as_deref())
        };
        let mut touched = sources.clone();
        touched.extend(destinations.iter().cloned());
        touched.extend(sources.iter().map(|k| target(k)));
        let _guard = self.locks.lock_many(&touched).await;
        let mut live = Vec::new();
        for full in &sources {
            if let Some(record) = self.read_live_record(full).await? {
                live.push((full, record));
            }
        }
        if live.is_empty() {
            return if moving {
                Err(CoreError::Range("ERR no such key".into()))
            } else {
                Ok(false)
            };
        }
        if !replace {
            for full in &destinations {
                if self.read_live_record(full).await?.is_some() {
                    return Ok(false);
                }
            }
        }
        let mut batch = Batch::new();
        for full in &destinations {
            let Some(record) = self.read_record(full).await? else {
                continue;
            };
            batch.delete(full.as_str());
            if let Some(at) = record.expires_at {
                batch.delete(keys::ttl_index_key(at as i64, full));
            }
            for companion in zset_companion_keys(full, &record.payload) {
                batch.delete(companion);
            }
        }
        for (full, record) in live {
            let moved = target(full);
            if moving {
                batch.delete(full.as_str());
                if let Some(at) = record.expires_at {
                    batch.delete(keys::ttl_index_key(at as i64, full));
                }
                for companion in zset_companion_keys(full, &record.payload) {
                    batch.delete(companion);
                }
            }
            batch.put(
                moved.as_str(),
                encode_record(&record.payload, record.expires_at),
            );
            if let Some(at) = record.expires_at {
                batch.put(keys::ttl_index_key(at as i64, &moved), Vec::new());
            }
            for companion in zset_companion_keys(&moved, &record.payload) {
                batch.put(companion, encode_record(&[], record.expires_at));
            }
        }
        self.commit_counted(batch, true, true).await?;
        Ok(true)
    }

    /// `renamenx`: renames only if `new_key` does not exist; true if renamed.
    #[ssdb_macros::operation(("renamenx", false))]
    pub async fn renamenx(&self, key: &str, new_key: &str) -> Result<bool> {
        if key == new_key || self.exists(new_key).await? {
            return Ok(false);
        }
        self.rename(key, new_key).await?;
        Ok(true)
    }

    /// `listLogicalKeys`: every live logical key whose name starts with `name_prefix`, each
    /// once, kind by kind in [`DATA_PREFIXES`] order, in storage order within a kind.
    async fn list_logical_keys(&self, name_prefix: &str) -> Result<Vec<String>> {
        let now = self.now();
        let mut seen = std::collections::HashSet::new();
        let mut names = Vec::new();
        for kind in DATA_PREFIXES {
            let prefix = keys::storage_prefix(kind, name_prefix);
            for (raw_key, raw_value) in self
                .store
                .iter(node_prefix_range(&prefix), Direction::Forward, None, None)
                .await?
            {
                let Some(parsed) = keys::parse_storage_key(&String::from_utf8_lossy(&raw_key))
                else {
                    continue;
                };
                if seen.contains(&parsed.name) || !parsed.name.starts_with(name_prefix) {
                    continue;
                }
                if decode_record(&raw_value)
                    .expires_at
                    .is_some_and(|at| at <= now)
                {
                    continue;
                }
                seen.insert(parsed.name.clone());
                names.push(parsed.name);
            }
        }
        Ok(names)
    }

    /// `keysUnder`: keys under a logical-name prefix (returned without it) matching `pattern`.
    pub async fn keys_under(&self, name_prefix: &str, pattern: &str) -> Result<Vec<String>> {
        Ok(self
            .list_logical_keys(name_prefix)
            .await?
            .into_iter()
            .map(|name| name[name_prefix.len()..].to_string())
            .filter(|k| glob_matches(pattern, k))
            .collect())
    }

    /// `keys`: keys of the local keyspace matching `pattern` (remote namespaces left out).
    #[ssdb_macros::operation(("keys", true))]
    pub async fn keys(&self, pattern: &str) -> Result<Vec<String>> {
        Ok(self
            .keys_under("", pattern)
            .await?
            .into_iter()
            .filter(|k| keys::split_namespace(k).server == "Local")
            .collect())
    }

    /// `randomkey`: one of [`keys`](Self::keys), or `None` when there is none.
    #[ssdb_macros::operation(("randomkey", true))]
    pub async fn randomkey(&self) -> Result<Option<String>> {
        let sample = getrandom::u64().map_err(crate::stats::error)?;
        self.randomkey_with((sample >> 11) as f64 / 9007199254740992.)
            .await
    }

    /// Select with a supplied uniform sample in [0,1), for repeatable workloads.
    #[ssdb_macros::operation(("randomkey",true))]
    pub async fn randomkey_with(&self, sample: f64) -> Result<Option<String>> {
        if !(0.0..1.0).contains(&sample) {
            return Err(CoreError::Range("Invalid sample".into()));
        }
        let mut all = self.keys("*").await?;
        if all.is_empty() {
            return Ok(None);
        }
        let i = (sample * all.len() as f64) as usize;
        Ok(Some(all.swap_remove(i)))
    }

    /// `dbsize`: how many local keys there are.
    #[ssdb_macros::operation(("dbsize", true))]
    pub async fn dbsize(&self) -> Result<usize> {
        Ok(self.keys("*").await?.len())
    }

    /// Clear data and derived rows, retaining configuration.
    #[ssdb_macros::operation(("flush",false))]
    pub async fn flush(&self) -> Result<()> {
        self.clear_data().await
    }

    /// `flush` / `flushall`: deletes every record except `config:` ones (configuration and
    /// format markers), in batches of 10,000 as in 0.5.
    #[ssdb_macros::operation(("flushall", false))]
    pub async fn flushall(&self) -> Result<()> {
        self.clear_data().await
    }
    /// Delete only records and companion indexes belonging to one remote server.
    #[ssdb_macros::operation(("flushall", false))]
    pub async fn flush_namespace(&self, server_id: &str) -> Result<()> {
        let prefix = keys::server_namespace_prefix(server_id);
        let belongs =
            |key: &str| keys::parse_storage_key(key).is_some_and(|p| p.name.starts_with(&prefix));
        let all = self
            .store
            .iter(KeyRange::all(), Direction::Forward, None, None)
            .await?;
        let mut batch = Batch::new();
        for (key, _) in all {
            let Ok(name) = std::str::from_utf8(&key) else {
                continue;
            };
            if belongs(name)
                || parse_ttl_index_key(name).is_some_and(|(_, primary)| belongs(primary))
                || keys::parse_any_zset_index_key(name).is_some_and(|p| p.name.starts_with(&prefix))
                || keys::parse_side_record_key(name)
                    .is_some_and(|logical| logical.starts_with(&prefix))
            {
                batch.delete(key);
                if batch.len() >= 10000 {
                    self.commit_batch(std::mem::take(&mut batch)).await?;
                }
            }
        }
        self.commit_batch(batch).await
    }
    /// Logical names of the records of one family under `prefix`, without it,
    /// in key order, at most `limit` (step 12.9, for the dashboard's Queues,
    /// Streams and Locks pages). `kind` is a side-record prefix (`q`, `lk`,
    /// `le`, whose names are escaped) or a data kind such as `x`.
    pub async fn record_names(
        &self,
        kind: &str,
        prefix: &str,
        limit: usize,
    ) -> Result<Vec<String>> {
        let side = keys::SIDE_RECORD_PREFIXES.contains(&kind);
        let start = if side {
            format!("{kind}:{}", keys::escape_key_name(prefix))
        } else {
            keys::storage_key(kind, prefix, None)
        };
        let rows = self
            .store
            .iter(
                KeyRange::prefix(start.as_bytes()),
                Direction::Forward,
                Some(limit),
                None,
            )
            .await?;
        Ok(rows
            .iter()
            .filter_map(|(key, _)| {
                let key = std::str::from_utf8(key).ok()?;
                let rest = key.split_once(':')?.1;
                let name = if side {
                    keys::unescape_key_name(rest)
                } else {
                    rest.to_owned()
                };
                name.strip_prefix(prefix).map(str::to_owned)
            })
            .collect())
    }

    pub(crate) async fn clear_data(&self) -> Result<()> {
        let all = self
            .store
            .iter(KeyRange::all(), Direction::Forward, None, None)
            .await?;
        let mut batch = Batch::new();
        for (key, _) in all {
            if key.starts_with(b"config:") {
                continue;
            }
            batch.delete(key);
            if batch.len() >= 10_000 {
                self.commit_batch(std::mem::take(&mut batch)).await?;
            }
        }
        self.commit_batch(batch).await?;
        Ok(())
    }

    /// `exists`: true if the key exists as any type.
    #[ssdb_macros::operation(("exists", true))]
    pub async fn exists(&self, key: &str) -> Result<bool> {
        Ok(self.key_type(key).await? != "none")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ssdb_storage::MemStorage;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn fixed_clock(t: &Arc<AtomicU64>) -> CoreOptions {
        let t = Arc::clone(t);
        CoreOptions {
            clock: Arc::new(move || t.load(Ordering::SeqCst)),
            ..CoreOptions::default()
        }
    }

    #[test]
    fn globs_match_like_javascript() {
        for (p, n, want) in [
            ("*", "", true),
            ("*", "anything", true),
            ("a*", "abc", true),
            ("a*c", "abxc", true),
            ("a*c", "abxd", false),
            ("?", "a", true),
            ("?", "😀", false),
            ("??", "😀", true),
            ("a.c", "abc", false),
            ("a.c", "a.c", true),
            ("[ab]", "a", false),
            ("[ab]", "[ab]", true),
            ("*", "a\nb", false),
            ("a?b", "a\rb", false),
            ("*b*", "aab", true),
            ("u:*:x", "u:1:2:x", true),
        ] {
            assert_eq!(glob_matches(p, n), want, "{p:?} {n:?}");
        }
    }

    #[test]
    fn ttl_index_keys_parse_like_node() {
        assert_eq!(
            parse_ttl_index_key("ttl/0000001700000000000/s:a/b"),
            Some((1_700_000_000_000, "s:a/b"))
        );
        assert_eq!(parse_ttl_index_key("ttl/12x/s:a"), Some((12, "s:a")));
        assert_eq!(parse_ttl_index_key("ttl/x/s:a"), None);
        assert_eq!(parse_ttl_index_key("ttl/1/"), None);
        assert_eq!(parse_ttl_index_key("ttl/1"), None);
    }

    /// The sweeper deletes an expired sorted-set member together with its `zs:` row.
    #[tokio::test]
    async fn sweep_deletes_zset_companion_rows() {
        let t = Arc::new(AtomicU64::new(1000));
        let core = Core::open(MemStorage::new(), fixed_clock(&t))
            .await
            .unwrap();
        let member = keys::storage_key("z", "board", Some("ann"));
        let index = keys::zset_index_key("board", 7.0, "ann");
        core.write_record(
            &member,
            &encode_payload(&Value::Number(7.0)),
            Some(2000),
            None,
        )
        .await
        .unwrap();
        let store = core.storage().inner();
        assert!(
            store.get(index.as_bytes()).unwrap().is_some(),
            "write_record puts the zs: row"
        );
        t.store(2000, Ordering::SeqCst);
        let stats = core.sweep_expired(DEFAULT_SWEEP_BATCH).await.unwrap();
        assert_eq!(
            stats,
            SweepStats {
                processed: 1,
                deleted: 1
            }
        );
        assert_eq!(store.get(member.as_bytes()).unwrap(), None);
        assert_eq!(
            store.get(index.as_bytes()).unwrap(),
            None,
            "zs: row left behind"
        );
        assert_eq!(
            store
                .get(keys::ttl_index_key(2000, &member).as_bytes())
                .unwrap(),
            None
        );
    }

    /// Fields enough for several pages, with expired ones first, in a hash and a sorted set.
    async fn large_key(core: &Core<MemStorage>, fields: usize) {
        for i in 0..fields {
            let ttl = (i < fields / 2).then_some(10.0);
            let (field, value) = (format!("f{i:05}"), Value::Number(i as f64));
            core.hset("big", &field, &value, ttl).await.unwrap();
            core.zset("big", &field, i as f64, ttl).await.unwrap();
        }
    }

    async fn dump(core: &Core<MemStorage>) -> Vec<String> {
        let all = core.storage();
        all.iter(KeyRange::all(), Direction::Forward, None, None)
            .await
            .unwrap()
            .into_iter()
            .map(|(k, _)| String::from_utf8(k).unwrap())
            .filter(|k| !k.starts_with("config:"))
            .collect()
    }

    /// Whole-key operations on keys larger than a page: every live field changes with its
    /// index rows, expired ones go, and nothing is left behind.
    #[tokio::test]
    async fn whole_key_operations_cover_every_page() {
        const FIELDS: usize = 3 * FIELD_PAGE + 7;
        let live = FIELDS - FIELDS / 2;
        let t = Arc::new(AtomicU64::new(1000));
        let core = Core::open(MemStorage::new(), fixed_clock(&t))
            .await
            .unwrap();
        large_key(&core, FIELDS).await;
        assert_eq!(core.ttl("big").await.unwrap(), -1);
        t.store(5000, Ordering::SeqCst);
        // The live fields come after pages of expired ones.
        assert_eq!(core.key_type("big").await.unwrap(), "hash");
        assert_eq!(core.ttl("big").await.unwrap(), -1);

        assert!(core.expire("big", 500.0).await.unwrap());
        assert_eq!(core.ttl("big").await.unwrap(), 500);
        let rows = dump(&core).await;
        let count = |prefix: &str| rows.iter().filter(|k| k.starts_with(prefix)).count();
        assert_eq!(
            [count("h:"), count("z:"), count("zs:"), count("ttl/")],
            [live, live, live, 2 * live],
            "expired fields and their index rows are gone"
        );
        assert!(core.persist("big").await.unwrap());
        assert!(!core.persist("big").await.unwrap());
        assert_eq!(core.ttl("big").await.unwrap(), -1);
        assert_eq!(core.zcard("big").await.unwrap(), live);

        let only = DelOptions {
            r#type: Some("hash".into()),
        };
        assert_eq!(core.del("big", &only).await.unwrap(), 1);
        assert_eq!(core.key_type("big").await.unwrap(), "zset");
        assert_eq!(core.del("big", &Default::default()).await.unwrap(), 1);
        assert_eq!(dump(&core).await, Vec::<String>::new());
        assert_eq!(core.del("big", &Default::default()).await.unwrap(), 0);
        assert_eq!(core.ttl("big").await.unwrap(), -2);
        assert_eq!(core.key_type("big").await.unwrap(), "none");
    }

    /// An expired key counts as absent for `del`, and its rows go.
    #[tokio::test]
    async fn del_of_an_expired_large_key_answers_zero() {
        let t = Arc::new(AtomicU64::new(1000));
        let core = Core::open(MemStorage::new(), fixed_clock(&t))
            .await
            .unwrap();
        large_key(&core, FIELD_PAGE).await;
        core.expire("big", 10.0).await.unwrap();
        t.store(5000, Ordering::SeqCst);
        assert_eq!(core.key_type("big").await.unwrap(), "none");
        assert_eq!(core.ttl("big").await.unwrap(), -2);
        assert_eq!(core.del("big", &Default::default()).await.unwrap(), 0);
        assert_eq!(dump(&core).await, Vec::<String>::new());
    }

    /// Writers of single fields wait for `expire`: none of their values is lost.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn whole_key_changes_do_not_lose_field_writes() {
        let core = Arc::new(
            Core::open(MemStorage::new(), CoreOptions::default())
                .await
                .unwrap(),
        );
        let fields = 2 * FIELD_PAGE;
        for i in 0..fields {
            core.hset("big", &format!("f{i}"), &Value::Number(0.0), None)
                .await
                .unwrap();
        }
        let mut writers = tokio::task::JoinSet::new();
        for w in 0..4 {
            let core = core.clone();
            writers.spawn(async move {
                for i in (w..fields).step_by(4) {
                    core.hincrby("big", &format!("f{i}"), 1.0).await.unwrap();
                }
            });
        }
        for _ in 0..5 {
            core.expire("big", 1e6).await.unwrap();
            core.persist("big").await.unwrap();
        }
        while let Some(done) = writers.join_next().await {
            done.unwrap();
        }
        let all = core.hgetall("big").await.unwrap();
        assert_eq!(all.len(), fields);
        assert!(all.iter().all(|(_, v)| *v == Value::Number(1.0)));
    }

    /// The background task sweeps on its own and stops cleanly.
    #[tokio::test]
    async fn background_sweeper_runs_and_stops() {
        let t = Arc::new(AtomicU64::new(1000));
        let core = Arc::new(
            Core::open(MemStorage::new(), fixed_clock(&t))
                .await
                .unwrap(),
        );
        core.set(
            "k",
            &Value::String("v".into()),
            &SetOptions {
                ttl: Some(10.0),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let handle = core.start_sweeper(5, DEFAULT_SWEEP_BATCH);
        t.store(5000, Ordering::SeqCst);
        let gone = async {
            while core.storage().inner().get(b"s:k").unwrap().is_some() {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(5), gone)
            .await
            .expect("the sweeper never ran");
        tokio::time::timeout(std::time::Duration::from_secs(5), handle.stop())
            .await
            .expect("stop hung");
    }
}
