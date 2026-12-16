//! `Core`: the data model on a [`Storage`], the Rust form of 0.5's `DatabaseCore`
//! (`sdk/core/index.ts`): the record layer, `get`, `set`, `del`, `exists` (5.6) and the TTL
//! operations (5.7); the other operations come in the next steps of phase 5.
//!
//! Every record is `codec` envelope + `value` payload under a `keys` storage key. A write
//! takes the key's lock ([`KeyLocks`]); a TTL write also puts `ttl/<expiresAt>/<key>`, and a
//! sorted-set member also puts its `zs:` index row, in the same batch. An expired record is
//! deleted (with its index rows) by the first locked read that finds it.

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use ssdb_storage::{AsyncStorage, Batch, Direction, KeyRange, Storage};

use crate::codec::{decode_record, encode_record};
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

/// Options of [`Core::open`].
#[derive(Clone)]
pub struct CoreOptions {
    /// The time source.
    pub clock: Clock,
}

impl Default for CoreOptions {
    fn default() -> Self {
        Self {
            clock: system_clock(),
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
    /// `TypeError` in 0.5: a bad argument or a wrong type (`ERR syntax error`, `WRONGTYPE ...`).
    Type(String),
    /// `RangeError` in 0.5: a number out of range.
    Range(String),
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
            Self::LegacyEncrypted => "LegacyEncryptedValueError",
            Self::Storage(_) => "Error",
        }
    }

    /// The message.
    pub fn message(&self) -> String {
        match self {
            Self::Type(m) | Self::Range(m) => m.clone(),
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
    store: AsyncStorage<S>,
    locks: KeyLocks,
    clock: Clock,
}

impl<S: Storage> std::fmt::Debug for Core<S> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Core").finish_non_exhaustive()
    }
}

/// The range 0.5 lists for "every record under `prefix`": `prefix` to `prefix` + U+FFFF,
/// inclusive. **0.5 bug, kept for parity:** in bytewise order a record whose next character
/// is above U+FFFF (4-byte UTF-8, `F0`...) sorts after the bound and is not listed.
fn node_prefix_range(prefix: &str) -> KeyRange {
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

impl<S: Storage> Core<S> {
    /// Opens the data model on `storage`. A store with no record at all is a new 0.5
    /// database and gets the two format markers, as 0.5 writes them on first open.
    pub async fn open(storage: S, options: CoreOptions) -> Result<Self> {
        let core = Self {
            store: AsyncStorage::new(storage),
            locks: KeyLocks::default(),
            clock: options.clock,
        };
        let any = core
            .store
            .iter(KeyRange::all(), Direction::Forward, Some(1), None)
            .await?;
        if any.is_empty() {
            let now = (core.clock)().to_string();
            let mut batch = Batch::new();
            batch
                .put(FIELD_KEYS_MARKER, now.as_bytes())
                .put(ZSET_INDEX_MARKER, now.as_bytes());
            core.store.write(batch, false).await?;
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
                self.store.write(batch, false).await?;
                Ok(None)
            }
            _ => Ok(Some(record)),
        }
    }

    /// True if the record exists and has not expired. Never deletes, so it needs no lock.
    async fn has_live_record(&self, full_key: &str) -> Result<bool> {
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
        self.store.write(batch, false).await?;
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
        self.store.write(batch, false).await?;
        Ok(1)
    }

    /// Every storage key that can hold part of the logical key `key`: the one record of each
    /// single-record kind (whether or not it exists) and every field of a hash or sorted set.
    async fn storage_keys_of(&self, key: &str, kinds: &[&str]) -> Result<Vec<String>> {
        let mut out = Vec::new();
        for &kind in kinds {
            if kind == "h" || kind == "z" {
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
    fn kinds_of_type(r#type: Option<&str>) -> Result<Vec<&'static str>> {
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
    fn validate_ttl(&self, ttl: f64) -> Result<u64> {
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
    pub async fn get(&self, key: &str) -> Result<Option<Value>> {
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
        Ok(Some(decode_payload(&record.payload)?))
    }

    /// `set`: writes a string key. 1, or 0 when `nx` / `xx` stopped the write; with `get`,
    /// the previous value (`Undefined` if none) either way.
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
    pub async fn del(&self, key: &str, options: &DelOptions) -> Result<u32> {
        let kinds = Self::kinds_of_type(options.r#type.as_deref())?;
        let full_keys = self.storage_keys_of(key, &kinds).await?;
        let _guard = self.locks.lock_many(&full_keys).await;
        let mut removed = 0;
        for full in &full_keys {
            removed += self.remove_live_record(full).await?;
        }
        Ok(u32::from(removed > 0))
    }

    /// `type`: the type name of the key (`string`, `hash`, ...), or `none`.
    pub async fn key_type(&self, key: &str) -> Result<&'static str> {
        let now = self.now();
        for kind in DATA_PREFIXES {
            let full = keys::storage_key(kind, key, None);
            let live = if kind == "h" || kind == "z" {
                self.store
                    .iter(node_prefix_range(&full), Direction::Forward, None, None)
                    .await?
                    .iter()
                    .any(|(_, raw)| decode_record(raw).expires_at.is_none_or(|at| at > now))
            } else {
                self.has_live_record(&full).await?
            };
            if live {
                return Ok(keys::kind_type_name(kind).expect("a data prefix"));
            }
        }
        Ok("none")
    }

    /// `ttl` / `pttl`: milliseconds until the key is gone (until its last record expires);
    /// -1 if any part never expires, -2 if the key does not exist.
    pub async fn ttl(&self, key: &str) -> Result<i64> {
        let now = self.now();
        let full_keys = self.storage_keys_of(key, &DATA_PREFIXES).await?;
        let raw = self
            .store
            .multi_get(full_keys.into_iter().map(String::into_bytes).collect())
            .await?;
        let mut remaining = -2i64;
        for record in raw.iter().flatten().map(|r| decode_record(r)) {
            match record.expires_at {
                Some(at) if at <= now => {}
                None => return Ok(-1),
                Some(at) => remaining = remaining.max((at - now) as i64),
            }
        }
        Ok(remaining)
    }

    /// `pttl`: the same as [`ttl`](Self::ttl) (both are in milliseconds in 0.5).
    pub async fn pttl(&self, key: &str) -> Result<i64> {
        self.ttl(key).await
    }

    /// Gives every live record of `key` the expiry `expires_at`, or with `None` removes it.
    /// Returns how many records changed.
    async fn set_key_expiry(&self, key: &str, expires_at: Option<u64>) -> Result<u32> {
        let full_keys = self.storage_keys_of(key, &DATA_PREFIXES).await?;
        let _guard = self.locks.lock_many(&full_keys).await;
        let mut changed = 0;
        for full in &full_keys {
            let Some(record) = self.read_live_record(full).await? else {
                continue;
            };
            if expires_at.is_none() && record.expires_at.is_none() {
                continue;
            }
            self.write_record(full, &record.payload, expires_at, record.expires_at)
                .await?;
            changed += 1;
        }
        Ok(changed)
    }

    /// `expire` / `pexpire`: expires the whole key, of any type, after `ttl` ms. False if it
    /// does not exist.
    pub async fn expire(&self, key: &str, ttl: f64) -> Result<bool> {
        let at = self.validate_ttl(ttl)?;
        Ok(self.set_key_expiry(key, Some(at)).await? > 0)
    }

    /// `pexpire`: the same as [`expire`](Self::expire).
    pub async fn pexpire(&self, key: &str, ttl: f64) -> Result<bool> {
        self.expire(key, ttl).await
    }

    /// `expireat`: expires the key at `timestamp_ms`; a time already past deletes it.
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
    pub async fn persist(&self, key: &str) -> Result<bool> {
        Ok(self.set_key_expiry(key, None).await? > 0)
    }

    /// `exists`: true if the key exists as any type.
    pub async fn exists(&self, key: &str) -> Result<bool> {
        Ok(self.key_type(key).await? != "none")
    }
}
