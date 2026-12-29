//! Scans and key pages, as 0.5 does them: `scan`, `streamScan`, `scanKeys` /
//! `scanKeysUnder`, `getAllKeys` and `getAllKeysPage`.
//!
//! The cursors are the strings 0.5 returns, so a cursor from one engine works on the other:
//! `scan` and `getAllKeysPage` return the last storage key they listed, and `scanKeys`
//! returns `<kind index>:<base64url of the last name>`, or `"0"` at the end. The ranges keep
//! 0.5's U+FFFF bound: in bytewise order a record whose next character is above U+FFFF sorts
//! after `prefix` + U+FFFF and is not listed (see `node_prefix_range` in [`crate::core`]).
//!
//! Every walk reads one snapshot, a chunk at a time, like a LevelDB iterator does.

use std::ops::Bound;

use ssdb_storage::{Direction, KeyRange, Storage};

use crate::codec::decode_record;
use crate::core::{Core, CoreError, Result, glob_matches, is_safe_integer};
use crate::js_json::{self, number_to_string};
use crate::keys::{self, DATA_PREFIXES};
use crate::value::{Value, base64_decode, base64_encode, decode_payload};

/// Entries read from the store per call while walking a range.
const WALK_CHUNK: usize = 256;

/// The `ScanKeys` cursor error.
const INVALID_CURSOR: &str = "ERR invalid cursor";

/// What a walk does after an entry.
enum Walk {
    Next,
    Stop,
    /// Goes on from this key (inclusive), as a LevelDB `seek`.
    Seek(Vec<u8>),
}

/// One `key` / `value` pair of a scan.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanEntry {
    /// The key: the logical name for `scan`, the storage key for `getAllKeys`.
    pub key: String,
    /// The decoded value.
    pub value: Value,
}

impl ScanEntry {
    /// `{ key, value }`.
    pub fn to_value(&self) -> Value {
        Value::Object(vec![
            ("key".into(), Value::String(self.key.clone())),
            ("value".into(), self.value.clone()),
        ])
    }
}

/// The result of `scan`: `cursor` is `None` (`null`) when there is nothing more.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanResult {
    /// The storage key to pass back as `cursor`, or `None` at the end.
    pub cursor: Option<String>,
    /// The entries of this page.
    pub entries: Vec<ScanEntry>,
}

impl ScanResult {
    /// `{ cursor, entries }`.
    pub fn to_value(&self) -> Value {
        Value::Object(vec![
            ("cursor".into(), cursor_value(&self.cursor)),
            (
                "entries".into(),
                Value::Array(self.entries.iter().map(ScanEntry::to_value).collect()),
            ),
        ])
    }
}

/// The result of `scanKeys`.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanKeysResult {
    /// The cursor to pass back, `"0"` at the end.
    pub cursor: String,
    /// The names of this page.
    pub keys: Vec<String>,
}

impl ScanKeysResult {
    /// `{ cursor, keys }`.
    pub fn to_value(&self) -> Value {
        Value::Object(vec![
            ("cursor".into(), Value::String(self.cursor.clone())),
            (
                "keys".into(),
                Value::Array(self.keys.iter().cloned().map(Value::String).collect()),
            ),
        ])
    }
}

/// One entry of `getAllKeysPage`: a storage key, its value and its expiry.
#[derive(Debug, Clone, PartialEq)]
pub struct KeyPageEntry {
    /// The storage key.
    pub key: String,
    /// The decoded value.
    pub value: Value,
    /// The absolute expiry in ms, if the record has one.
    pub expires_at: Option<u64>,
}

/// The result of `getAllKeysPage`.
#[derive(Debug, Clone, PartialEq)]
pub struct KeyPageResult {
    /// The storage key to pass back as `cursor`, or `None` at the end.
    pub cursor: Option<String>,
    /// The entries of this page.
    pub entries: Vec<KeyPageEntry>,
}

impl KeyPageResult {
    /// `{ cursor, entries: [{ key, value, expiresAt? }] }`.
    pub fn to_value(&self) -> Value {
        let entries = self
            .entries
            .iter()
            .map(|e| {
                let mut o = vec![
                    ("key".into(), Value::String(e.key.clone())),
                    ("value".into(), e.value.clone()),
                ];
                if let Some(at) = e.expires_at {
                    o.push(("expiresAt".into(), Value::Number(at as f64)));
                }
                Value::Object(o)
            })
            .collect();
        Value::Object(vec![
            ("cursor".into(), cursor_value(&self.cursor)),
            ("entries".into(), Value::Array(entries)),
        ])
    }
}

fn cursor_value(cursor: &Option<String>) -> Value {
    cursor.clone().map_or(Value::Null, Value::String)
}

/// The options of `scan` and `streamScan`.
#[derive(Debug, Clone, PartialEq)]
pub struct ScanOptions {
    /// Logical-name prefix; `""` lists every string key.
    pub prefix: String,
    /// Page size, an integer from 1 to 5000 (`scan` default 100, `streamScan` 500).
    pub limit: f64,
    /// The cursor of the previous page; `None` starts at the beginning.
    pub cursor: Option<String>,
}

impl ScanOptions {
    /// `scan` options from a wire options object, read as 0.5 reads them: a missing or
    /// `null` prefix is `""`, a missing or `null` limit 100, and a falsy cursor none.
    pub fn from_value(options: &Value) -> Self {
        Self::read(options, 100.0)
    }

    /// `streamScan` options: like [`from_value`](Self::from_value), with a page size of
    /// `limit` (500 when missing) capped at 5000.
    pub fn stream_from_value(options: &Value) -> Self {
        let mut o = Self::read(options, 500.0);
        o.limit = o.limit.min(5000.0);
        o
    }

    fn read(options: &Value, default_limit: f64) -> Self {
        Self {
            prefix: field(options, "prefix").map_or_else(String::new, js_string),
            limit: field(options, "limit").map_or(default_limit, js_number),
            cursor: field(options, "cursor")
                .filter(|c| truthy(c))
                .map(js_string),
        }
    }
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            prefix: String::new(),
            limit: 100.0,
            cursor: None,
        }
    }
}

/// The options of `scanKeys`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ScanKeysOptions {
    /// The cursor of the previous page; `None` or `"0"` starts at the beginning.
    pub cursor: Option<String>,
    /// Names to return per page, an integer from 1 to 10000 (default 10).
    pub count: Option<f64>,
    /// A glob the names must match.
    pub pattern: Option<String>,
    /// Only keys of this type (`string`, `hash`, ...).
    pub r#type: Option<String>,
}

impl ScanKeysOptions {
    /// `scanKeys` options from a wire options object. Errors as 0.5 throws them for a
    /// `type` that is not a string and for a cursor that is not a string.
    pub fn from_value(options: &Value) -> Result<Self> {
        // `count` and `type` are only defaulted when undefined: a null fails their checks.
        let count = field_or_null(options, "count").map(js_number);
        if let Some(c) = count {
            check_count(c)?;
        }
        let r#type = match field_or_null(options, "type") {
            None => None,
            Some(Value::String(t)) => Some(t.clone()),
            Some(other) => {
                return Err(unknown_type(&js_json::stringify(&other.to_wire())));
            }
        };
        let cursor = match field_or_null(options, "cursor") {
            None | Some(Value::Null) => None,
            Some(Value::String(c)) => Some(c.clone()),
            // 0.5 compares with "0" before it makes a string, so a number 0 is not the start.
            Some(other) => {
                let text = js_string(other);
                if text == "0" {
                    return Err(CoreError::Range(INVALID_CURSOR.into()));
                }
                Some(text)
            }
        };
        Ok(Self {
            cursor,
            count,
            pattern: field_or_null(options, "match").map(js_string),
            r#type,
        })
    }
}

/// The options of `getAllKeysPage`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct KeyPageOptions {
    /// Page size, an integer from 1 to 500 (default 100).
    pub limit: Option<f64>,
    /// The cursor of the previous page.
    pub cursor: Option<String>,
    /// Case-insensitive text the storage key or its readable form must contain.
    pub search: Option<String>,
    /// Only keys of this type (`string`, `hash`, `exact-set`, ...).
    pub r#type: Option<String>,
    /// Only keys of this namespace (`Local`, a server id, or `all`).
    pub namespace: Option<String>,
}

impl KeyPageOptions {
    /// `getAllKeysPage` options from a wire options object, with 0.5's checks and errors.
    pub fn from_value(options: &Value) -> Result<Self> {
        let limit = field(options, "limit").map(js_number);
        check_page_limit(limit)?;
        let cursor = match field_or_null(options, "cursor") {
            None | Some(Value::Null) => None,
            Some(Value::String(c)) => Some(c.clone()),
            Some(_) => return Err(CoreError::Type("Key page cursor must be a string".into())),
        };
        let text = |name: &str, label: &str| match field_or_null(options, name) {
            None => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.clone())),
            Some(_) => Err(CoreError::Type(format!(
                "Key page {label} must be a string"
            ))),
        };
        Ok(Self {
            limit,
            cursor,
            search: text("search", "search")?,
            r#type: text("type", "type")?,
            namespace: text("namespace", "namespace")?,
        })
    }
}

/// A property of an options object; `undefined` and `null` count as missing.
fn field<'a>(options: &'a Value, name: &str) -> Option<&'a Value> {
    field_or_null(options, name).filter(|v| !matches!(v, Value::Null))
}

/// A property of an options object; only `undefined` counts as missing.
fn field_or_null<'a>(options: &'a Value, name: &str) -> Option<&'a Value> {
    match options {
        Value::Object(fields) => fields
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v)
            .filter(|v| !matches!(v, Value::Undefined)),
        _ => None,
    }
}

/// JavaScript truthiness.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Undefined | Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => *n != 0.0 && !n.is_nan(),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// A number as 0.5's integer checks see it: anything else is NaN and fails them.
fn js_number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => *n,
        _ => f64::NAN,
    }
}

/// JavaScript `String(v)`.
pub(crate) fn js_string(v: &Value) -> String {
    match v {
        Value::Undefined => "undefined".into(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => number_to_string(*n),
        Value::String(s) => s.clone(),
        Value::Utf16(u) => String::from_utf16_lossy(u),
        Value::Bytes(b) => String::from_utf8_lossy(b).into_owned(),
        Value::Array(items) => items
            .iter()
            .map(|i| match i {
                Value::Undefined | Value::Null => String::new(),
                other => js_string(other),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

fn unknown_type(quoted: &str) -> CoreError {
    let names: Vec<&str> = DATA_PREFIXES
        .iter()
        .filter_map(|&p| keys::kind_type_name(p))
        .collect();
    CoreError::Type(format!(
        "Unknown key type {quoted}; expected one of {}",
        names.join(", ")
    ))
}

fn check_scan_limit(limit: f64) -> Result<()> {
    if limit.fract() != 0.0 || !(1.0..=5000.0).contains(&limit) {
        return Err(CoreError::Range(
            "Scan limit must be an integer from 1 to 5000".into(),
        ));
    }
    Ok(())
}

fn check_count(count: f64) -> Result<()> {
    if !is_safe_integer(count) || !(1.0..=10_000.0).contains(&count) {
        return Err(CoreError::Range(
            "SCAN count must be an integer from 1 to 10000".into(),
        ));
    }
    Ok(())
}

fn check_page_limit(limit: Option<f64>) -> Result<()> {
    let limit = limit.unwrap_or(100.0);
    if limit.fract() != 0.0 || !(1.0..=500.0).contains(&limit) {
        return Err(CoreError::Range(
            "Key page limit must be an integer from 1 to 500".into(),
        ));
    }
    Ok(())
}

/// `Buffer.toString("base64url")`: no padding, `-` and `_`.
fn base64url(bytes: &[u8]) -> String {
    base64_encode(bytes)
        .trim_end_matches('=')
        .replace('+', "-")
        .replace('/', "_")
}

/// `text` followed by U+FFFF, the inclusive end 0.5 gives a prefix range.
fn ffff_end(text: &str) -> Bound<Vec<u8>> {
    let mut end = text.as_bytes().to_vec();
    end.extend_from_slice("\u{FFFF}".as_bytes());
    Bound::Included(end)
}

/// Parses a `scanKeys` cursor as `/^(\d+):(.*)$/` does: the kind index and the rest. `.`
/// does not match line terminators.
fn parse_scan_keys_cursor(cursor: &str) -> Option<(f64, &str)> {
    let (digits, rest) = cursor.split_once(':')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if rest.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    Some((digits.parse::<f64>().ok()?, rest))
}

/// The type `getAllKeysPage` gives a storage key, from the text before its first `:`.
fn key_page_type(key: &str) -> &'static str {
    match key.split(':').next().unwrap_or("") {
        "s" => "string",
        "h" => "hash",
        "z" => "zset",
        "l" => "list",
        "st" => "set",
        "pf" => "exact-set",
        "geo" => "geospatial",
        "x" => "stream",
        "json" => "json",
        "rl" => "ratelimit",
        _ => "unknown",
    }
}

fn is_expired(raw_value: &[u8], now: u64) -> bool {
    decode_record(raw_value)
        .expires_at
        .is_some_and(|at| at <= now)
}

impl<S: Storage> Core<S> {
    /// Walks `start`..`end` forward on one snapshot, a chunk at a time, calling `visit` for
    /// each entry until it stops or the range ends.
    async fn walk(
        &self,
        mut start: Bound<Vec<u8>>,
        end: Bound<Vec<u8>>,
        mut visit: impl FnMut(&[u8], &[u8]) -> Result<Walk>,
    ) -> Result<()> {
        let snapshot = self.store.snapshot().await?;
        loop {
            let range = KeyRange {
                start: start.clone(),
                end: end.clone(),
            };
            let chunk = self
                .store
                .iter(
                    range,
                    Direction::Forward,
                    Some(WALK_CHUNK),
                    Some(snapshot.clone()),
                )
                .await?;
            let mut seek = None;
            for (k, v) in &chunk {
                match visit(k, v)? {
                    Walk::Next => {}
                    Walk::Stop => return Ok(()),
                    Walk::Seek(to) => {
                        seek = Some(to);
                        break;
                    }
                }
            }
            start = match (seek, chunk.last()) {
                (Some(to), _) => Bound::Included(to),
                (None, Some((last, _))) if chunk.len() == WALK_CHUNK => {
                    Bound::Excluded(last.clone())
                }
                _ => return Ok(()),
            };
        }
    }

    /// `scan`: a page of string keys under `prefix`, with their values, in storage order.
    /// Expired keys are skipped. The cursor is the last storage key listed.
    #[ssdb_macros::operation(("scan", true))]
    pub async fn scan(&self, options: &ScanOptions) -> Result<ScanResult> {
        check_scan_limit(options.limit)?;
        let limit = options.limit as usize;
        let key_prefix = keys::storage_key("s", &options.prefix, None);
        let start = match &options.cursor {
            Some(c) => Bound::Excluded(c.as_bytes().to_vec()),
            None => Bound::Included(key_prefix.as_bytes().to_vec()),
        };
        let now = self.now();
        let mut entries = Vec::new();
        let mut last_key = None;
        let mut has_more = false;
        let mut failure = None;
        self.walk(start, ffff_end(&key_prefix), |raw_key, raw_value| {
            let key = String::from_utf8_lossy(raw_key);
            if !key.starts_with(&key_prefix) {
                return Ok(Walk::Stop);
            }
            let record = decode_record(raw_value);
            if record.expires_at.is_some_and(|at| at <= now) {
                return Ok(Walk::Next);
            }
            if entries.len() == limit {
                has_more = true;
                return Ok(Walk::Stop);
            }
            match decode_payload(record.payload) {
                Ok(value) => entries.push(ScanEntry {
                    key: key[2..].to_string(),
                    value,
                }),
                Err(e) => {
                    failure = Some(e);
                    return Ok(Walk::Stop);
                }
            }
            self.record_read(record.payload.len());
            last_key = Some(key.into_owned());
            Ok(Walk::Next)
        })
        .await?;
        if let Some(e) = failure {
            return Err(e.into());
        }
        Ok(ScanResult {
            cursor: if has_more { last_key } else { None },
            entries,
        })
    }

    /// `streamScan`: every entry `scan` would list from `options`, page by page. Each call
    /// of [`ScanStream::next_page`] reads one page of `options.limit` entries.
    pub fn stream_scan(&self, options: ScanOptions) -> ScanStream<'_, S> {
        ScanStream {
            core: self,
            options,
            done: false,
        }
    }

    /// `scanKeys`: a page of the local keyspace's names (remote namespaces left out).
    #[ssdb_macros::operation(("scanKeys", true))]
    pub async fn scan_keys(&self, options: &ScanKeysOptions) -> Result<ScanKeysResult> {
        let mut result = self.scan_keys_under("", options).await?;
        result
            .keys
            .retain(|k| keys::split_namespace(k).server == "Local");
        Ok(result)
    }

    /// `scanKeysUnder`: a page of names starting with `name_prefix` (returned without it),
    /// at most `count` per call, kind by kind, one name per hash or sorted set. A call
    /// stops after examining `count` * 100 records even if it found fewer names.
    pub async fn scan_keys_under(
        &self,
        name_prefix: &str,
        options: &ScanKeysOptions,
    ) -> Result<ScanKeysResult> {
        let count = options.count.unwrap_or(10.0);
        check_count(count)?;
        let count = count as usize;
        let kinds = Self::kinds_of_type(options.r#type.as_deref())?;
        let mut start_kind = 0;
        let mut after = None;
        if let Some(cursor) = options.cursor.as_deref().filter(|&c| c != "0") {
            let (index, rest) = parse_scan_keys_cursor(cursor)
                .filter(|&(i, _)| i < kinds.len() as f64)
                .ok_or_else(|| CoreError::Range(INVALID_CURSOR.into()))?;
            start_kind = index as usize;
            after = Some(String::from_utf8_lossy(&base64_decode(rest)).into_owned());
        }
        let now = self.now();
        let mut names = Vec::new();
        let mut examined = 0usize;
        for (k, &kind) in kinds.iter().enumerate().skip(start_kind) {
            let fielded = kind == "h" || kind == "z";
            let base = keys::storage_prefix(kind, name_prefix);
            let start = match &after {
                Some(after) if k == start_kind => {
                    let from = if fielded {
                        let name = format!("{name_prefix}{after}");
                        format!("{kind}:{};", keys::escape_key_name(&name))
                    } else {
                        format!("{kind}:{name_prefix}{after}")
                    };
                    Bound::Excluded(from.into_bytes())
                }
                _ => Bound::Included(base.as_bytes().to_vec()),
            };
            let mut cursor = None;
            self.walk(start, ffff_end(&base), |raw_key, raw_value| {
                examined += 1;
                let Some(parsed) = keys::parse_storage_key(&String::from_utf8_lossy(raw_key))
                else {
                    return Ok(Walk::Next);
                };
                if !parsed.name.starts_with(name_prefix) || is_expired(raw_value, now) {
                    return Ok(Walk::Next);
                }
                let name = &parsed.name[name_prefix.len()..];
                if options
                    .pattern
                    .as_deref()
                    .is_none_or(|p| glob_matches(p, name))
                {
                    names.push(name.to_string());
                }
                if names.len() >= count || examined >= count * 100 {
                    cursor = Some(format!("{k}:{}", base64url(name.as_bytes())));
                    return Ok(Walk::Stop);
                }
                Ok(if fielded {
                    // A hash or sorted set is one key: skip its remaining fields.
                    let to = format!("{kind}:{};", keys::escape_key_name(&parsed.name));
                    Walk::Seek(to.into_bytes())
                } else {
                    Walk::Next
                })
            })
            .await?;
            if let Some(cursor) = cursor {
                return Ok(ScanKeysResult {
                    cursor,
                    keys: names,
                });
            }
        }
        Ok(ScanKeysResult {
            cursor: "0".into(),
            keys: names,
        })
    }

    /// `getAllKeys`: every live data record of the store (no `config:` or index rows), with
    /// its storage key and value. Loads the whole keyspace: use [`get_all_keys_page`]
    /// (Self::get_all_keys_page) for anything large.
    #[ssdb_macros::operation(("getAllKeys", true))]
    pub async fn get_all_keys(&self) -> Result<Vec<ScanEntry>> {
        let mut list = Vec::new();
        let mut failure = None;
        let now = self.now();
        self.walk(Bound::Unbounded, Bound::Unbounded, |raw_key, raw_value| {
            let key = String::from_utf8_lossy(raw_key);
            if key.starts_with("config:") || keys::is_derived_key(&key) {
                return Ok(Walk::Next);
            }
            let record = decode_record(raw_value);
            if record.expires_at.is_some_and(|at| at <= now) {
                return Ok(Walk::Next);
            }
            match decode_payload(record.payload) {
                Ok(value) => list.push(ScanEntry {
                    key: key.into_owned(),
                    value,
                }),
                Err(e) => {
                    failure = Some(e);
                    return Ok(Walk::Stop);
                }
            }
            Ok(Walk::Next)
        })
        .await?;
        match failure {
            Some(e) => Err(e.into()),
            None => Ok(list),
        }
    }

    /// `getAllKeysPage`: a page of live data records in storage order, filtered by a
    /// case-insensitive `search` (of the storage key or its readable form), a `type` and a
    /// `namespace` (`all` for every one). The cursor is the last storage key listed.
    #[ssdb_macros::operation(("getAllKeysPage", true))]
    pub async fn get_all_keys_page(&self, options: &KeyPageOptions) -> Result<KeyPageResult> {
        self.get_all_keys_page_under(options, None).await
    }

    /// Page only records with the supplied logical prefix, independent of namespace labels.
    /// `search` then looks at the key without that prefix, as the namespace's owner sees it.
    pub async fn get_all_keys_page_under(
        &self,
        options: &KeyPageOptions,
        prefix: Option<&str>,
    ) -> Result<KeyPageResult> {
        check_page_limit(options.limit)?;
        let limit = options.limit.unwrap_or(100.0) as usize;
        let search = options
            .search
            .as_deref()
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase);
        let wanted_type = options.r#type.as_deref().filter(|t| !t.is_empty());
        let wanted_namespace = options
            .namespace
            .as_deref()
            .filter(|n| !n.is_empty() && *n != "all");
        let start = match options.cursor.as_deref().filter(|c| !c.is_empty()) {
            Some(c) => Bound::Excluded(c.as_bytes().to_vec()),
            None => Bound::Included(Vec::new()),
        };
        let now = self.now();
        let mut entries = Vec::new();
        let mut last_key = None;
        let mut has_more = false;
        let mut failure = None;
        self.walk(start, Bound::Unbounded, |raw_key, raw_value| {
            let key = String::from_utf8_lossy(raw_key);
            if key.starts_with("config:") || keys::is_derived_key(&key) {
                return Ok(Walk::Next);
            }
            if prefix.is_some_and(|prefix| {
                !keys::parse_storage_key(&key).is_some_and(|p| p.name.starts_with(prefix))
            }) {
                return Ok(Walk::Next);
            }
            if let Some(search) = &search {
                let found = match (prefix, keys::parse_storage_key(&key)) {
                    (Some(prefix), Some(p)) => {
                        let name = p.name.strip_prefix(prefix).unwrap_or(&p.name);
                        let field = p.field.map_or_else(String::new, |f| format!(":{f}"));
                        format!("{}:{name}{field}", p.kind)
                            .to_lowercase()
                            .contains(search.as_str())
                    }
                    _ => {
                        key.to_lowercase().contains(search.as_str())
                            || keys::readable_storage_key(&key)
                                .to_lowercase()
                                .contains(search.as_str())
                    }
                };
                if !found {
                    return Ok(Walk::Next);
                }
            }
            if wanted_type.is_some_and(|t| t != key_page_type(&key)) {
                return Ok(Walk::Next);
            }
            if let Some(wanted) = wanted_namespace {
                let namespace = keys::parse_storage_key(&key).map_or_else(
                    || "Local".to_string(),
                    |p| keys::split_namespace(&p.name).server,
                );
                if namespace != wanted {
                    return Ok(Walk::Next);
                }
            }
            let record = decode_record(raw_value);
            if record.expires_at.is_some_and(|at| at <= now) {
                return Ok(Walk::Next);
            }
            if entries.len() == limit {
                has_more = true;
                return Ok(Walk::Stop);
            }
            match decode_payload(record.payload) {
                Ok(value) => entries.push(KeyPageEntry {
                    key: key.to_string(),
                    value,
                    expires_at: record.expires_at,
                }),
                Err(e) => {
                    failure = Some(e);
                    return Ok(Walk::Stop);
                }
            }
            last_key = Some(key.into_owned());
            Ok(Walk::Next)
        })
        .await?;
        if let Some(e) = failure {
            return Err(e.into());
        }
        Ok(KeyPageResult {
            cursor: if has_more { last_key } else { None },
            entries,
        })
    }
}

/// The pages of a `streamScan`, from [`Core::stream_scan`].
#[derive(Debug)]
pub struct ScanStream<'a, S: Storage> {
    core: &'a Core<S>,
    options: ScanOptions,
    done: bool,
}

impl<S: Storage> ScanStream<'_, S> {
    /// The next page of entries, or `None` when the scan is over. A page can be empty only
    /// when the whole scan is.
    pub async fn next_page(&mut self) -> Result<Option<Vec<ScanEntry>>> {
        if self.done {
            return Ok(None);
        }
        let page = self.core.scan(&self.options).await?;
        match page.cursor {
            Some(cursor) => self.options.cursor = Some(cursor),
            None => self.done = true,
        }
        Ok(Some(page.entries))
    }

    /// Every remaining entry, in order.
    pub async fn collect(mut self) -> Result<Vec<ScanEntry>> {
        let mut all = Vec::new();
        while let Some(page) = self.next_page().await? {
            all.extend(page);
        }
        Ok(all)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cursors_parse_like_the_regexp() {
        assert_eq!(parse_scan_keys_cursor("0:YQ"), Some((0.0, "YQ")));
        assert_eq!(parse_scan_keys_cursor("12:"), Some((12.0, "")));
        assert_eq!(parse_scan_keys_cursor("1:a:b"), Some((1.0, "a:b")));
        assert_eq!(parse_scan_keys_cursor(":a"), None);
        assert_eq!(parse_scan_keys_cursor("x:a"), None);
        assert_eq!(parse_scan_keys_cursor("1:a\nb"), None);
        assert_eq!(parse_scan_keys_cursor("0"), None);
    }

    #[test]
    fn base64url_like_node() {
        assert_eq!(base64url(b"bulk:003"), "YnVsazowMDM");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }

    /// A hash is one name however many fields it has, and a cursor taken on a hash resumes
    /// after all of its fields (0.5 seeks past `h:<name>;`).
    #[tokio::test]
    async fn hashes_are_listed_once_and_resumed_past() {
        use crate::core::CoreOptions;
        use crate::value::encode_payload;
        let core = Core::open(ssdb_storage::MemStorage::new(), CoreOptions::default())
            .await
            .unwrap();
        let one = encode_payload(&Value::Number(1.0));
        for (kind, name, field) in [
            ("s", "a", None),
            ("h", "app", Some("x")),
            ("h", "user:1", Some("f1")),
            ("h", "user:1", Some("f2")),
            ("h", "user:1", Some("f3")),
            ("h", "user:2", Some("f1")),
        ] {
            let key = keys::storage_key(kind, name, field);
            core.write_record(&key, &one, None, None).await.unwrap();
        }
        let all = core.scan_keys(&ScanKeysOptions::default()).await.unwrap();
        assert_eq!(all.keys, ["a", "app", "user:1", "user:2"]);
        assert_eq!(all.cursor, "0");

        let mut options = ScanKeysOptions {
            count: Some(1.0),
            r#type: Some("hash".into()),
            ..Default::default()
        };
        let mut pages = Vec::new();
        loop {
            let page = core.scan_keys(&options).await.unwrap();
            pages.push(page.keys);
            if page.cursor == "0" {
                break;
            }
            options.cursor = Some(page.cursor);
        }
        assert_eq!(pages, [vec!["app"], vec!["user:1"], vec!["user:2"], vec![]]);
    }

    #[test]
    fn js_string_like_javascript() {
        assert_eq!(js_string(&Value::Number(5.0)), "5");
        assert_eq!(
            js_string(&Value::Array(vec![Value::Null, Value::Bool(true)])),
            ",true"
        );
        assert_eq!(js_string(&Value::Object(vec![])), "[object Object]");
    }
}
