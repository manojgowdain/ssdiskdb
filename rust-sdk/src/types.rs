use crate::{Result, Value};
use serde_json::{Map, Value as Json, json};
use std::{collections::BTreeMap, time::Duration};

/// Milliseconds, with a positive duration below one rounded up, because 0
/// would make the key expire at once.
pub(crate) fn milliseconds(duration: Duration) -> u64 {
    let whole = u64::try_from(duration.as_millis()).unwrap_or(u64::MAX);
    if whole == 0 && !duration.is_zero() { 1 } else { whole }
}

pub(crate) fn ttl_options(ttl: Option<Duration>) -> Json {
    ttl.map_or_else(|| json!({}), |ttl| json!({ "ttl": milliseconds(ttl) }))
}

/// How long a key has left; see [`Client::ttl`](crate::Client::ttl).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ttl {
    /// It never expires.
    Never,
    /// It expires after this time.
    After(Duration),
}

/// Options of [`Client::set_with`](crate::Client::set_with).
#[derive(Debug, Clone, Default)]
pub struct SetOptions {
    ttl: Option<Duration>,
    flags: Vec<&'static str>,
}

impl SetOptions {
    /// Writes always, without expiry.
    pub fn new() -> Self {
        Self::default()
    }

    /// Expires the key after this time. Without it the key never expires, even
    /// if it had an expiry before.
    pub fn ttl(mut self, ttl: Duration) -> Self {
        self.ttl = Some(ttl);
        self
    }

    /// Writes only if the key does not exist.
    pub fn if_not_exists(self) -> Self {
        self.flag("nx")
    }

    /// Writes only if the key exists.
    pub fn if_exists(self) -> Self {
        self.flag("xx")
    }

    /// Keeps the key's current expiry.
    pub fn keep_ttl(self) -> Self {
        self.flag("keepTtl")
    }

    pub(crate) fn flag(mut self, name: &'static str) -> Self {
        self.flags.push(name);
        self
    }

    pub(crate) fn json(&self) -> Json {
        let mut options = ttl_options(self.ttl);
        for flag in &self.flags {
            options[*flag] = json!(true);
        }
        options
    }
}

/// One write of [`Client::batch`](crate::Client::batch) or [`Client::atomic`](crate::Client::atomic).
#[derive(Debug, Clone)]
pub struct Operation(BTreeMap<String, Value>);

fn fields<const N: usize>(entries: [(&str, Value); N]) -> BTreeMap<String, Value> {
    entries.into_iter().map(|(name, value)| (name.to_string(), value)).collect()
}

impl Operation {
    /// Stores a string key.
    pub fn set(key: &str, value: impl Into<Value>) -> Self {
        Self(fields([("type", "set".into()), ("key", key.into()), ("value", value.into())]))
    }

    /// Deletes a string key.
    pub fn delete(key: &str) -> Self {
        Self(fields([("type", "delete".into()), ("key", key.into())]))
    }

    /// Adds to an integer counter. Only for `atomic`.
    pub fn incr(key: &str, by: i64) -> Self {
        Self(fields([("type", "incr".into()), ("key", key.into()), ("by", by.into())]))
    }

    /// Stores a hash field. Only for `atomic`.
    pub fn hset(key: &str, field: &str, value: impl Into<Value>) -> Self {
        Self(fields([("type", "hset".into()), ("key", key.into()), ("field", field.into()), ("value", value.into())]))
    }

    /// Deletes a hash field. Only for `atomic`.
    pub fn hdel(key: &str, field: &str) -> Self {
        Self(fields([("type", "hdel".into()), ("key", key.into()), ("field", field.into())]))
    }

    /// Adds to an integer hash field. Only for `atomic`.
    pub fn hincr(key: &str, field: &str, by: i64) -> Self {
        Self(fields([("type", "hincrby".into()), ("key", key.into()), ("field", field.into()), ("by", by.into())]))
    }

    /// Expires what a `set` or `hset` writes after this time.
    pub fn ttl(mut self, ttl: Duration) -> Self {
        self.0.insert("ttl".into(), Value::Int(i64::try_from(milliseconds(ttl)).unwrap_or(i64::MAX)));
        self
    }

    /// Keeps the current expiry of the key of a `set`. Only for `atomic`.
    pub fn keep_ttl(mut self) -> Self {
        self.0.insert("keepTtl".into(), true.into());
        self
    }

    pub(crate) fn json(self) -> Result<Json> {
        Value::Object(self.0).to_wire()
    }
}

/// A condition of [`Client::atomic`](crate::Client::atomic).
#[derive(Debug, Clone)]
pub struct Check(BTreeMap<String, Value>);

impl Check {
    /// Holds if the string key has exactly this value.
    pub fn equals(key: &str, value: impl Into<Value>) -> Self {
        Self(fields([("key", key.into()), ("equals", value.into())]))
    }

    /// Holds if the string key exists, or with `false` if it does not.
    pub fn exists(key: &str, exists: bool) -> Self {
        Self(fields([("key", key.into()), ("exists", exists.into())]))
    }

    /// Checks this field of the hash `key` instead of a string key.
    pub fn field(mut self, field: &str) -> Self {
        self.0.insert("field".into(), field.into());
        self
    }

    pub(crate) fn json(self) -> Result<Json> {
        Value::Object(self.0).to_wire()
    }
}

/// The outcome of [`Client::atomic`](crate::Client::atomic).
#[derive(Debug, Clone, PartialEq)]
pub struct AtomicResult {
    /// False if a check failed; nothing was written then.
    pub ok: bool,
    /// The index of the first failed check.
    pub failed_check: Option<usize>,
    /// One entry per operation if `ok`.
    pub results: Vec<Value>,
}

fn put(options: &mut Map<String, Json>, name: &str, value: Option<impl Into<Json>>) {
    if let Some(value) = value {
        options.insert(name.into(), value.into());
    }
}

/// Selects keys for [`Client::scan_keys`](crate::Client::scan_keys) and [`Client::scan_iter`](crate::Client::scan_iter).
#[derive(Debug, Clone, Default)]
pub struct ScanKeysOptions {
    pub(crate) cursor: Option<String>,
    pattern: Option<String>,
    count: Option<u32>,
    key_type: Option<String>,
}

impl ScanKeysOptions {
    /// Every key.
    pub fn new() -> Self {
        Self::default()
    }

    /// Continues a scan.
    pub fn cursor(mut self, cursor: &str) -> Self {
        self.cursor = Some(cursor.into());
        self
    }

    /// Only keys matching a glob pattern with `*` and `?`.
    pub fn matching(mut self, pattern: &str) -> Self {
        self.pattern = Some(pattern.into());
        self
    }

    /// About how many keys to fetch per request (100 unless set).
    pub fn count(mut self, count: u32) -> Self {
        self.count = Some(count);
        self
    }

    /// Only one type: `string`, `hash`, `zset`, `list`, `set`, `pf`, `geo`, `stream` or `json`.
    pub fn key_type(mut self, name: &str) -> Self {
        self.key_type = Some(name.into());
        self
    }

    pub(crate) fn json(self) -> Json {
        let mut options = Map::new();
        put(&mut options, "cursor", self.cursor);
        put(&mut options, "match", self.pattern);
        put(&mut options, "count", self.count.or(Some(100)));
        put(&mut options, "type", self.key_type);
        Json::Object(options)
    }
}

/// One page of keys.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanKeysResult {
    /// For the next call; `"0"` means that the scan is complete.
    pub cursor: String,
    /// The keys, possibly none before the end.
    pub keys: Vec<String>,
}

/// Selects string keys for [`Client::scan`](crate::Client::scan).
#[derive(Debug, Clone, Default)]
pub struct ScanOptions {
    prefix: Option<String>,
    limit: Option<u32>,
    cursor: Option<String>,
}

impl ScanOptions {
    /// Every string key.
    pub fn new() -> Self {
        Self::default()
    }

    /// Only keys that start with this.
    pub fn prefix(mut self, prefix: &str) -> Self {
        self.prefix = Some(prefix.into());
        self
    }

    /// The page size (100 unless set, up to 5000).
    pub fn limit(mut self, limit: u32) -> Self {
        self.limit = Some(limit);
        self
    }

    /// Continues a scan.
    pub fn cursor(mut self, cursor: &str) -> Self {
        self.cursor = Some(cursor.into());
        self
    }

    pub(crate) fn json(self) -> Json {
        let mut options = Map::new();
        put(&mut options, "prefix", self.prefix);
        put(&mut options, "limit", self.limit);
        put(&mut options, "cursor", self.cursor);
        Json::Object(options)
    }
}

/// One page of string keys and their values.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanResult {
    /// For the next call; `None` after the last page.
    pub cursor: Option<String>,
    /// Keys and values, in key order.
    pub entries: Vec<(String, Value)>,
}

/// Selects records for [`Client::get_all_keys_page`](crate::Client::get_all_keys_page).
#[derive(Debug, Clone, Default)]
pub struct KeyPageOptions {
    cursor: Option<String>,
    limit: Option<u32>,
    search: Option<String>,
    key_type: Option<String>,
}

impl KeyPageOptions {
    /// Every record.
    pub fn new() -> Self {
        Self::default()
    }

    /// Continues a listing.
    pub fn cursor(mut self, cursor: &str) -> Self {
        self.cursor = Some(cursor.into());
        self
    }

    /// The page size (100 unless set, up to 500).
    pub fn limit(mut self, limit: u32) -> Self {
        self.limit = Some(limit);
        self
    }

    /// Only records whose storage key contains this text, ignoring case.
    pub fn search(mut self, text: &str) -> Self {
        self.search = Some(text.into());
        self
    }

    /// Only one type: `string`, `hash`, `zset`, `list`, `set`, `exact-set`, `geospatial`, `stream` or `json`.
    pub fn key_type(mut self, name: &str) -> Self {
        self.key_type = Some(name.into());
        self
    }

    pub(crate) fn json(self) -> Json {
        let mut options = Map::new();
        put(&mut options, "cursor", self.cursor);
        put(&mut options, "limit", self.limit);
        put(&mut options, "search", self.search);
        put(&mut options, "type", self.key_type);
        Json::Object(options)
    }
}

/// One page of stored records.
#[derive(Debug, Clone, PartialEq)]
pub struct KeyPage {
    /// For the next call; `None` after the last page.
    pub cursor: Option<String>,
    /// The records, by storage key.
    pub entries: Vec<KeyEntry>,
}

/// A stored record.
#[derive(Debug, Clone, PartialEq)]
pub struct KeyEntry {
    /// The storage key, which starts with the type: `s:name`, `h:hash:field` and so on.
    pub key: String,
    /// The value.
    pub value: Value,
    /// When it expires, in milliseconds since 1970.
    pub expires_at: Option<i64>,
}

/// Selects sorted-set members by score. A bound is a number as text, `-inf` or
/// `+inf`, and excludes the number itself with `(` in front, as in `(5`.
#[derive(Debug, Clone)]
pub struct ScoreRange {
    pub(crate) min: String,
    pub(crate) max: String,
    offset: u32,
    count: Option<u32>,
}

impl ScoreRange {
    /// Members with `min <= score <= max`.
    pub fn new(min: impl ToString, max: impl ToString) -> Self {
        Self { min: min.to_string(), max: max.to_string(), offset: 0, count: None }
    }

    /// Every member.
    pub fn all() -> Self {
        Self::new("-inf", "+inf")
    }

    /// Skips `offset` matching members, and returns at most `count`.
    pub fn page(mut self, offset: u32, count: u32) -> Self {
        (self.offset, self.count) = (offset, Some(count));
        self
    }

    pub(crate) fn json(&self, with_scores: bool) -> Json {
        let mut options = json!({ "offset": self.offset, "withScores": with_scores });
        if let Some(count) = self.count {
            options["count"] = json!(count);
        }
        options
    }
}

/// One operation of [`Client::bitfield`](crate::Client::bitfield), on a single
/// bit and not, as in Redis, on an integer field.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BitOperation {
    /// Reads the bit at an offset.
    Get(u32),
    /// Sets the bit at an offset, and returns the previous one.
    Set(u32, bool),
    /// Adds to the bit at an offset.
    IncrBy(u32, i64),
}

impl BitOperation {
    pub(crate) fn json(self) -> Json {
        match self {
            Self::Get(offset) => json!({ "operation": "GET", "offset": offset }),
            Self::Set(offset, bit) => json!({ "operation": "SET", "offset": offset, "value": u8::from(bit) }),
            Self::IncrBy(offset, amount) => json!({ "operation": "INCRBY", "offset": offset, "value": amount }),
        }
    }
}

/// A place in a geospatial key.
#[derive(Debug, Clone, PartialEq)]
pub struct GeoMember {
    /// Degrees east.
    pub longitude: f64,
    /// Degrees north.
    pub latitude: f64,
    /// Its name.
    pub member: String,
}

impl GeoMember {
    /// A place.
    pub fn new(longitude: f64, latitude: f64, member: &str) -> Self {
        Self { longitude, latitude, member: member.into() }
    }
}

/// A unit of distance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GeoUnit {
    /// Meters.
    Meters,
    /// Kilometers.
    Kilometers,
    /// Miles.
    Miles,
}

impl GeoUnit {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Meters => "m",
            Self::Kilometers => "km",
            Self::Miles => "mi",
        }
    }
}

/// One entry of a stream.
#[derive(Debug, Clone, PartialEq)]
pub struct StreamEntry {
    /// Its ID, such as `1700000000000-0`.
    pub id: String,
    /// Its fields.
    pub fields: BTreeMap<String, Value>,
}

/// A token-bucket limit for [`Client::rate_limit`](crate::Client::rate_limit).
#[derive(Debug, Clone)]
pub struct RateLimit {
    limit: u32,
    period: Duration,
    burst: Option<u32>,
    cost: Option<u32>,
}

impl RateLimit {
    /// `limit` requests per `period`.
    pub fn new(limit: u32, period: Duration) -> Self {
        Self { limit, period, burst: None, cost: None }
    }

    /// The most requests at once (`limit` unless set).
    pub fn burst(mut self, burst: u32) -> Self {
        self.burst = Some(burst);
        self
    }

    /// How many requests this one counts as (1 unless set); 0 checks without counting.
    pub fn cost(mut self, cost: u32) -> Self {
        self.cost = Some(cost);
        self
    }

    pub(crate) fn json(&self) -> Json {
        let mut options = Map::new();
        put(&mut options, "limit", Some(self.limit));
        put(&mut options, "period", Some(milliseconds(self.period)));
        put(&mut options, "burst", self.burst);
        put(&mut options, "cost", self.cost);
        Json::Object(options)
    }
}

/// The answer of [`Client::rate_limit`](crate::Client::rate_limit).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RateLimitResult {
    /// Whether the request may go ahead.
    pub allowed: bool,
    /// The configured limit.
    pub limit: i64,
    /// How many requests would be allowed right now, after this one.
    pub remaining: i64,
    /// How long until this request would be allowed: zero when it was, and
    /// `None` when its cost is above the burst, so it never can be.
    pub retry_after: Option<Duration>,
    /// How long until the bucket is full again.
    pub reset_after: Duration,
}
