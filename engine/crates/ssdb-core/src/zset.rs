//! Sorted-set members and their score index (Node 0.5).
use std::ops::Bound::{Excluded, Included};

use ssdb_storage::{Batch, Direction, KeyRange, Storage};

use crate::codec::decode_record;
use crate::core::{Core, CoreError, Result, is_safe_integer, zset_companion_keys};
use crate::keys;
use crate::value::{Value, decode_payload, encode_payload};

impl<S: Storage> Core<S> {
    /// Inserts or replaces a score and its optional TTL in milliseconds.
    /// Both cases return 1. write_record replaces the old index rows atomically.
    #[ssdb_macros::operation(("zset", false))]
    pub async fn zset(
        &self,
        name: &str,
        member: &str,
        score: f64,
        ttl: Option<f64>,
    ) -> Result<u32> {
        if !score.is_finite() {
            return Err(CoreError::Type("ERR value is not a valid float".into()));
        }
        let full = keys::storage_key("z", name, Some(member));
        let expires_at = ttl.map(|t| self.validate_ttl(t)).transpose()?;
        let _guard = self.locks.lock(full.as_bytes()).await;
        self.write_record(
            &full,
            &encode_payload(&Value::Number(score)),
            expires_at,
            None,
        )
        .await?;
        Ok(1)
    }

    /// Returns the stored value, removing expired records on access.
    #[ssdb_macros::operation(("zget", true))]
    pub async fn zget(&self, name: &str, member: &str) -> Result<Option<Value>> {
        let full = keys::storage_key("z", name, Some(member));
        let _guard = self.locks.lock(full.as_bytes()).await;
        match self.read_live_record(&full).await? {
            Some(r) => {
                self.record_read(r.payload.len());
                Ok(Some(decode_payload(&r.payload)?))
            }
            None => Ok(None),
        }
    }

    /// Only finite numeric values qualify as scores.
    #[ssdb_macros::operation(("zscore", true))]
    pub async fn zscore(&self, name: &str, member: &str) -> Result<Option<f64>> {
        Ok(match self.zget(name, member).await? {
            Some(Value::Number(score)) if score.is_finite() => Some(score),
            _ => None,
        })
    }

    /// Removes the member and its index rows. Returns 1 for a live member.
    #[ssdb_macros::operation(("zdel", false))]
    pub async fn zdel(&self, name: &str, member: &str) -> Result<u32> {
        let full = keys::storage_key("z", name, Some(member));
        let _guard = self.locks.lock(full.as_bytes()).await;
        self.remove_live_record(&full).await
    }

    /// Alias for zdel.
    #[ssdb_macros::operation(("zrem", false))]
    pub async fn zrem(&self, name: &str, member: &str) -> Result<u32> {
        self.zdel(name, member).await
    }

    /// Counts live score index rows without deleting expired ones.
    #[ssdb_macros::operation(("zcard", true))]
    pub async fn zcard(&self, name: &str) -> Result<usize> {
        let range = KeyRange {
            start: Included(keys::zset_index_prefix(name).into_bytes()),
            end: Excluded(keys::zset_index_end(name).into_bytes()),
        };
        self.count_index(range).await
    }

    // Use one snapshot across pages. An expired row must never consume a limit slot.
    async fn walk_index(
        &self,
        mut range: KeyRange,
        direction: Direction,
        mut visit: impl FnMut(&[u8]) -> bool,
    ) -> Result<()> {
        const PAGE: usize = 256;
        let now = self.now();
        let snapshot = self.store.snapshot().await?;
        loop {
            let rows = self
                .store
                .iter(range.clone(), direction, Some(PAGE), Some(snapshot.clone()))
                .await?;
            for (key, raw) in &rows {
                if decode_record(raw).expires_at.is_none_or(|at| at > now) && !visit(key) {
                    return Ok(());
                }
            }
            if rows.len() < PAGE {
                return Ok(());
            }
            let next = Excluded(rows[PAGE - 1].0.clone());
            match direction {
                Direction::Forward => range.start = next,
                Direction::Backward => range.end = next,
            }
        }
    }

    async fn count_index(&self, range: KeyRange) -> Result<usize> {
        let mut count = 0;
        self.walk_index(range, Direction::Forward, |_| {
            count += 1;
            true
        })
        .await?;
        Ok(count)
    }

    /// Zero-based ascending rank, or None for a missing member.
    #[ssdb_macros::operation(("zrank", true))]
    pub async fn zrank(&self, name: &str, member: &str) -> Result<Option<usize>> {
        let Some(score) = self.zscore(name, member).await? else {
            return Ok(None);
        };
        self.count_index(KeyRange {
            start: Included(keys::zset_index_prefix(name).into_bytes()),
            end: Excluded(keys::zset_index_key(name, score, member).into_bytes()),
        })
        .await
        .map(Some)
    }

    /// Zero-based descending rank, reversing ties as well.
    #[ssdb_macros::operation(("zrevrank", true))]
    pub async fn zrevrank(&self, name: &str, member: &str) -> Result<Option<usize>> {
        let Some(score) = self.zscore(name, member).await? else {
            return Ok(None);
        };
        self.count_index(KeyRange {
            start: Excluded(keys::zset_index_key(name, score, member).into_bytes()),
            end: Excluded(keys::zset_index_end(name).into_bytes()),
        })
        .await
        .map(Some)
    }

    async fn zscan(
        &self,
        name: &str,
        bounds: Bounds,
        direction: Direction,
        mut visit: impl FnMut(String, f64) -> bool,
    ) -> Result<()> {
        if bounds.empty() {
            return Ok(());
        }
        let prefix = keys::zset_index_prefix(name);
        // A colon follows the fixed-width score. A semicolon sorts after all its ties.
        let range = KeyRange {
            start: Included(
                format!("{prefix}{}", keys::encode_score(bounds.low.value)).into_bytes(),
            ),
            end: Excluded(
                format!("{prefix}{};", keys::encode_score(bounds.high.value)).into_bytes(),
            ),
        };
        self.walk_index(range, direction, |key| {
            let Some((score, member)) =
                keys::parse_zset_index_key(&String::from_utf8_lossy(key), &prefix)
            else {
                return true;
            };
            !bounds.contains(score) || visit(member, score)
        })
        .await
    }

    async fn collect_range(
        &self,
        name: &str,
        bounds: Bounds,
        direction: Direction,
        mut skip: usize,
        count: usize,
        scored: bool,
    ) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        if count == 0 {
            return Ok(out);
        }
        self.zscan(name, bounds, direction, |member, score| {
            if skip > 0 {
                skip -= 1;
                return true;
            }
            let member = Value::String(member);
            out.push(if scored {
                Value::Object(vec![
                    ("member".into(), member),
                    ("score".into(), Value::Number(score)),
                ])
            } else {
                member
            });
            out.len() < count
        })
        .await?;
        Ok(out)
    }

    async fn by_rank(
        &self,
        name: &str,
        mut start: f64,
        mut stop: f64,
        scored: bool,
        direction: Direction,
    ) -> Result<Vec<Value>> {
        if start.fract() != 0.0 || stop.fract() != 0.0 {
            let op = if matches!(direction, Direction::Forward) {
                "ZRANGE"
            } else {
                "ZREVRANGE"
            };
            return Err(CoreError::Range(format!("{op} offsets must be integers")));
        }
        if start < 0.0 || stop < 0.0 {
            let n = self.zcard(name).await? as f64;
            if start < 0.0 {
                start = (n + start).max(0.0);
            }
            if stop < 0.0 {
                stop += n;
            }
        }
        if stop < start {
            return Ok(vec![]);
        }
        self.collect_range(
            name,
            Bounds::ALL,
            direction,
            start as usize,
            (stop - start + 1.0) as usize,
            scored,
        )
        .await
    }

    /// Inclusive ascending ranks. Negative ranks count from the end.
    #[ssdb_macros::operation(("zrange", true))]
    pub async fn zrange(
        &self,
        name: &str,
        start: f64,
        stop: f64,
        with_scores: bool,
    ) -> Result<Vec<Value>> {
        self.by_rank(name, start, stop, with_scores, Direction::Forward)
            .await
    }

    /// Inclusive descending ranks. Negative ranks count from the end.
    #[ssdb_macros::operation(("zrevrange", true))]
    pub async fn zrevrange(
        &self,
        name: &str,
        start: f64,
        stop: f64,
        with_scores: bool,
    ) -> Result<Vec<Value>> {
        self.by_rank(name, start, stop, with_scores, Direction::Backward)
            .await
    }

    /// Ascending scores. Prefix a bound with ( to exclude it.
    #[ssdb_macros::operation(("zrangebyscore", true))]
    pub async fn zrangebyscore(
        &self,
        name: &str,
        min: &Value,
        max: &Value,
        options: ZRangeOptions,
    ) -> Result<Vec<Value>> {
        self.by_score(name, Bounds::parse(min, max)?, options, Direction::Forward)
            .await
    }

    /// The descending operation takes the maximum first.
    #[ssdb_macros::operation(("zrevrangebyscore", true))]
    pub async fn zrevrangebyscore(
        &self,
        name: &str,
        max: &Value,
        min: &Value,
        options: ZRangeOptions,
    ) -> Result<Vec<Value>> {
        self.by_score(name, Bounds::parse(min, max)?, options, Direction::Backward)
            .await
    }

    async fn by_score(
        &self,
        name: &str,
        bounds: Bounds,
        options: ZRangeOptions,
        direction: Direction,
    ) -> Result<Vec<Value>> {
        let offset = limit(options.offset.unwrap_or(0.0), "offset")?;
        let count = match options.count {
            None => usize::MAX,
            Some(n) if n < 0.0 => usize::MAX,
            Some(n) => limit(n, "count")?,
        };
        self.collect_range(name, bounds, direction, offset, count, options.with_scores)
            .await
    }

    /// Count live members within the score bounds.
    #[ssdb_macros::operation(("zcount", true))]
    pub async fn zcount(&self, name: &str, min: &Value, max: &Value) -> Result<usize> {
        let mut count = 0;
        self.zscan(
            name,
            Bounds::parse(min, max)?,
            Direction::Forward,
            |_, _| {
                count += 1;
                true
            },
        )
        .await?;
        Ok(count)
    }

    /// Atomically add to a score, preserving expiry. Missing scores start at zero.
    #[ssdb_macros::operation(("zincrby", false))]
    pub async fn zincrby(&self, name: &str, member: &str, increment: f64) -> Result<f64> {
        if !increment.is_finite() {
            return Err(CoreError::Type("ERR value is not a valid float".into()));
        }
        let full = keys::storage_key("z", name, Some(member));
        let _guard = self.locks.lock(full.as_bytes()).await;
        let record = self.read_live_record(&full).await?;
        let current = match &record {
            None => 0.0,
            Some(r) => match decode_payload(&r.payload)? {
                Value::Number(n) if n.is_finite() => n,
                _ => return Err(CoreError::Type("ERR hash value is not a float".into())),
            },
        };
        let next = current + increment;
        if !next.is_finite() {
            return Err(CoreError::Range(
                "ERR resulting score is not a finite number".into(),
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

    /// Remove live members in the score interval in a single batch.
    #[ssdb_macros::operation(("zremrangebyscore", false))]
    pub async fn zremrangebyscore(&self, name: &str, min: &Value, max: &Value) -> Result<usize> {
        let bounds = Bounds::parse(min, max)?;
        let mut full = Vec::new();
        self.zscan(name, bounds, Direction::Forward, |member, _| {
            full.push(keys::storage_key("z", name, Some(&member)));
            true
        })
        .await?;
        if full.is_empty() {
            return Ok(0);
        }
        // A member can move between the snapshot and lock acquisition.
        let _guard = self.locks.lock_many(&full).await;
        let rows = self
            .store
            .multi_get(full.iter().map(|k| k.as_bytes().to_vec()).collect())
            .await?;
        let now = self.now();
        let mut batch = Batch::new();
        let mut removed = 0;
        for (key, raw) in full.iter().zip(rows) {
            let Some(raw) = raw else { continue };
            let record = decode_record(&raw);
            if record.expires_at.is_some_and(|at| at <= now) {
                continue;
            }
            if !matches!(decode_payload(record.payload)?,Value::Number(n) if bounds.contains(n)) {
                continue;
            }
            batch.delete(key.as_str());
            if let Some(at) = record.expires_at {
                batch.delete(keys::ttl_index_key(at as i64, key));
            }
            for companion in zset_companion_keys(key, record.payload) {
                batch.delete(companion);
            }
            removed += 1;
        }
        self.commit_counted(batch, false, false).await?;
        Ok(removed)
    }
}

#[derive(Default, Clone, Copy, Debug)]
/// Pagination and output options for score ranges.
pub struct ZRangeOptions {
    /// Return objects containing member and score instead of strings.
    pub with_scores: bool,
    /// Number of matching live members to skip.
    pub offset: Option<f64>,
    /// A negative or absent count returns all remaining members.
    pub count: Option<f64>,
}

fn limit(n: f64, label: &str) -> Result<usize> {
    if !is_safe_integer(n) || n < 0.0 {
        return Err(CoreError::Range(format!(
            "{label} must be a non-negative integer"
        )));
    }
    Ok(n as usize)
}

#[derive(Clone, Copy)]
struct ScoreBound {
    value: f64,
    exclusive: bool,
}

impl ScoreBound {
    fn parse(v: &Value, label: &str) -> Result<Self> {
        let message = || format!("ERR {label} is not a float");
        let (value, exclusive) = match v {
            Value::Number(n) => (*n, false),
            Value::String(s) => {
                let raw = s.strip_prefix('(');
                let text = raw
                    .unwrap_or(s)
                    .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
                    .to_ascii_lowercase();
                let n = match text.as_str() {
                    "-inf" => f64::NEG_INFINITY,
                    "inf" | "+inf" => f64::INFINITY,
                    _ => parse_numeric_bound(&text),
                };
                (n, raw.is_some())
            }
            _ => return Err(CoreError::Type(message())),
        };
        if value.is_nan() {
            return Err(CoreError::Range(message()));
        }
        Ok(Self { value, exclusive })
    }
}

// Node applies Number(text) after lowercasing, including unsigned radix literals.
fn parse_numeric_bound(text: &str) -> f64 {
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = text.strip_prefix(prefix) {
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits.chars().fold(0.0, |n, c| {
                n * f64::from(radix) + c.to_digit(radix).map_or(f64::NAN, f64::from)
            });
        }
    }
    if text.contains("infinity") {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}

#[derive(Clone, Copy)]
struct Bounds {
    low: ScoreBound,
    high: ScoreBound,
}
impl Bounds {
    const ALL: Self = Self {
        low: ScoreBound {
            value: f64::NEG_INFINITY,
            exclusive: false,
        },
        high: ScoreBound {
            value: f64::INFINITY,
            exclusive: false,
        },
    };
    fn parse(min: &Value, max: &Value) -> Result<Self> {
        Ok(Self {
            low: ScoreBound::parse(min, "min")?,
            high: ScoreBound::parse(max, "max")?,
        })
    }
    fn empty(self) -> bool {
        self.low.value > self.high.value
            || (self.low.value == self.high.value && (self.low.exclusive || self.high.exclusive))
    }
    fn contains(self, n: f64) -> bool {
        (n > self.low.value || (!self.low.exclusive && n == self.low.value))
            && (n < self.high.value || (!self.high.exclusive && n == self.high.value))
    }
}
