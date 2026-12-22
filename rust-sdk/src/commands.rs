//! The operation catalog, one method per operation.
use crate::{
    AtomicResult, BitOperation, Check, Client, GeoMember, GeoUnit, KeyEntry, KeyPage, KeyPageOptions, Operation, RateLimit,
    RateLimitResult, Result, ScanKeysOptions, ScanKeysResult, ScanOptions, ScanResult, ScoreRange, SetOptions, StreamEntry, Ttl, Value,
    client::Access::{Read, Write},
    types::{milliseconds, ttl_options},
    value::{Answer, undefined},
};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Value as Json, json};
use std::{
    collections::BTreeMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Object = BTreeMap<String, Value>;

/// Takes a field out of an answer; a missing one reads as null.
fn take<T: Answer>(answer: &mut Json, name: &str) -> Result<T> {
    T::read(answer.get_mut(name).map(Json::take).unwrap_or_default())
}

/// The cursor of a page, null after the last one.
fn cursor(answer: &mut Json) -> Option<String> {
    answer.get_mut("cursor").and_then(|cursor| cursor.as_str().map(Into::into))
}

impl Answer for KeyEntry {
    fn read(mut json: Json) -> Result<Self> {
        Ok(Self {
            key: take(&mut json, "key")?,
            value: take(&mut json, "value")?,
            expires_at: json.get("expiresAt").and_then(Json::as_i64),
        })
    }
}

impl Answer for StreamEntry {
    fn read(mut json: Json) -> Result<Self> {
        Ok(Self { id: take(&mut json, "id")?, fields: take(&mut json, "fields")? })
    }
}

/// A member with its score.
impl Answer for (String, f64) {
    fn read(mut json: Json) -> Result<Self> {
        Ok((take(&mut json, "member")?, take(&mut json, "score")?))
    }
}

fn entries<K: Into<String>, V: Into<Value>>(entries: impl IntoIterator<Item = (K, V)>, ttl: Option<Duration>) -> Result<Json> {
    let entry = |(key, value): (K, V)| {
        let mut fields = ttl_options(ttl);
        fields["key"] = Json::String(key.into());
        fields["value"] = value.into().to_wire()?;
        Ok(fields)
    };
    entries.into_iter().map(entry).collect::<Result<_>>().map(Json::Array)
}

fn values<V: Into<Value>>(values: impl IntoIterator<Item = V>) -> Result<Json> {
    values.into_iter().map(|value| value.into().to_wire()).collect::<Result<_>>().map(Json::Array)
}

fn object<K: Into<String>, V: Into<Value>>(fields: impl IntoIterator<Item = (K, V)>) -> Result<Json> {
    Value::Object(fields.into_iter().map(|(name, value)| (name.into(), value.into())).collect()).to_wire()
}

/// Strings and keys.
impl Client {
    /// The value of a string key, or `None`. A stored null is `Some(Value::Null)`.
    pub async fn get(&self, key: &str) -> Result<Option<Value>> {
        self.call(Read, "get", vec![json!(key)]).await
    }

    /// [`Client::get`] into any type `serde` can deserialize.
    pub async fn get_as<T: DeserializeOwned>(&self, key: &str) -> Result<Option<T>> {
        self.get(key).await?.map(Value::decode).transpose()
    }

    /// Stores a value without expiry.
    pub async fn set(&self, key: &str, value: impl Into<Value>) -> Result<()> {
        self.set_with(key, value, SetOptions::new()).await.map(drop)
    }

    /// Stores anything `serde` can serialize to JSON, without expiry.
    pub async fn set_json(&self, key: &str, value: &(impl Serialize + ?Sized)) -> Result<()> {
        let value = Value::json(value)?;
        self.set(key, value).await
    }

    /// Stores a value with options. Returns false if one of them stopped the write.
    pub async fn set_with(&self, key: &str, value: impl Into<Value>, options: SetOptions) -> Result<bool> {
        let value = value.into().to_wire()?;
        self.call(Write, "set", vec![json!(key), value, options.json()]).await
    }

    /// Stores a value with options and returns the previous one.
    pub async fn set_get(&self, key: &str, value: impl Into<Value>, options: SetOptions) -> Result<Option<Value>> {
        let value = value.into().to_wire()?;
        self.call(Write, "set", vec![json!(key), value, options.flag("get").json()]).await
    }

    /// Stores a value only if the string key does not exist.
    pub async fn setnx(&self, key: &str, value: impl Into<Value>, ttl: Option<Duration>) -> Result<bool> {
        let value = value.into().to_wire()?;
        self.call(Write, "setnx", vec![json!(key), value, ttl_options(ttl)]).await
    }

    /// Stores a value and returns the previous one.
    pub async fn getset(&self, key: &str, value: impl Into<Value>, ttl: Option<Duration>) -> Result<Option<Value>> {
        let value = value.into().to_wire()?;
        self.call(Write, "getset", vec![json!(key), value, ttl_options(ttl)]).await
    }

    /// Appends to a string value; returns the new length in UTF-8 bytes.
    pub async fn append(&self, key: &str, text: &str) -> Result<i64> {
        self.call(Write, "append", vec![json!(key), json!(text)]).await
    }

    /// The length of a string value in UTF-8 bytes, 0 if it is missing.
    pub async fn strlen(&self, key: &str) -> Result<i64> {
        self.call(Read, "strlen", vec![json!(key)]).await
    }

    /// Deletes a key of any type. Returns whether it existed.
    pub async fn del(&self, key: &str) -> Result<bool> {
        self.call(Write, "del", vec![json!(key)]).await
    }

    /// Deletes only this type of a key: `string`, `hash`, `zset`, `list`,
    /// `set`, `pf`, `geo`, `stream` or `json`.
    pub async fn del_type(&self, key: &str, key_type: &str) -> Result<bool> {
        self.call(Write, "del", vec![json!(key), json!({ "type": key_type })]).await
    }

    /// The same as [`Client::del`].
    pub async fn unlink(&self, key: &str) -> Result<bool> {
        self.call(Write, "unlink", vec![json!(key)]).await
    }

    /// Whether the key exists as any type.
    pub async fn exists(&self, key: &str) -> Result<bool> {
        self.call(Read, "exists", vec![json!(key)]).await
    }

    /// Expires a key of any type after this time. False if it does not exist.
    pub async fn expire(&self, key: &str, ttl: Duration) -> Result<bool> {
        self.call(Write, "expire", vec![json!(key), json!(milliseconds(ttl))]).await
    }

    /// The same as [`Client::expire`].
    pub async fn pexpire(&self, key: &str, ttl: Duration) -> Result<bool> {
        self.call(Write, "pexpire", vec![json!(key), json!(milliseconds(ttl))]).await
    }

    /// Expires a key at a time.
    pub async fn expireat(&self, key: &str, at: SystemTime) -> Result<bool> {
        let since = at.duration_since(UNIX_EPOCH).unwrap_or_default();
        self.call(Write, "expireat", vec![json!(key), json!(milliseconds(since))]).await
    }

    /// How long a key has left, or `None` if it does not exist.
    pub async fn ttl(&self, key: &str) -> Result<Option<Ttl>> {
        self.remaining("ttl", key).await
    }

    /// The same as [`Client::ttl`].
    pub async fn pttl(&self, key: &str) -> Result<Option<Ttl>> {
        self.remaining("pttl", key).await
    }

    async fn remaining(&self, action: &str, key: &str) -> Result<Option<Ttl>> {
        let left: i64 = self.call(Read, action, vec![json!(key)]).await?;
        Ok(match u64::try_from(left) {
            Ok(left) => Some(Ttl::After(Duration::from_millis(left))),
            Err(_) if left == -1 => Some(Ttl::Never),
            Err(_) => None,
        })
    }

    /// Removes a key's expiry. Returns whether it had one.
    pub async fn persist(&self, key: &str) -> Result<bool> {
        self.call(Write, "persist", vec![json!(key)]).await
    }

    /// The key's type (see [`Client::del_type`] for the names), or `none`.
    pub async fn key_type(&self, key: &str) -> Result<String> {
        self.call(Read, "type", vec![json!(key)]).await
    }

    /// Renames a key, replacing `new_key`. A missing key is an [`Error::Operation`](crate::Error::Operation).
    pub async fn rename(&self, key: &str, new_key: &str) -> Result<()> {
        self.call(Write, "rename", vec![json!(key), json!(new_key)]).await
    }

    /// Renames a key unless `new_key` exists.
    pub async fn renamenx(&self, key: &str, new_key: &str) -> Result<bool> {
        self.call(Write, "renamenx", vec![json!(key), json!(new_key)]).await
    }

    /// Every key matching a glob pattern with `*` and `?`. For many keys prefer
    /// [`Client::scan_iter`].
    pub async fn keys(&self, pattern: &str) -> Result<Vec<String>> {
        self.call(Read, "keys", vec![json!(pattern)]).await
    }

    /// One page of keys. See [`Client::scan_iter`].
    pub async fn scan_keys(&self, options: ScanKeysOptions) -> Result<ScanKeysResult> {
        let mut page: Json = self.call(Read, "scanKeys", vec![options.json()]).await?;
        Ok(ScanKeysResult { cursor: take(&mut page, "cursor")?, keys: take(&mut page, "keys")? })
    }

    /// One page of string keys and their values, in key order.
    pub async fn scan(&self, options: ScanOptions) -> Result<ScanResult> {
        let mut page: Json = self.call(Read, "scan", vec![options.json()]).await?;
        let entries: Vec<KeyEntry> = take(&mut page, "entries")?;
        Ok(ScanResult { cursor: cursor(&mut page), entries: entries.into_iter().map(|entry| (entry.key, entry.value)).collect() })
    }

    /// A random key, or `None` if there are none.
    pub async fn randomkey(&self) -> Result<Option<String>> {
        self.call(Read, "randomkey", vec![]).await
    }

    /// The number of keys in this namespace.
    pub async fn dbsize(&self) -> Result<i64> {
        self.call(Read, "dbsize", vec![]).await
    }

    /// The values of several string keys, `None` for the missing ones.
    pub async fn mget(&self, keys: &[&str]) -> Result<Vec<Option<Value>>> {
        self.call(Read, "mget", vec![json!(keys)]).await
    }

    /// Stores several string keys in one atomic write and returns how many.
    /// The expiry applies to each.
    pub async fn mset<K: Into<String>, V: Into<Value>>(
        &self,
        values: impl IntoIterator<Item = (K, V)>,
        ttl: Option<Duration>,
    ) -> Result<i64> {
        let entries = entries(values, ttl)?;
        self.call(Write, "mset", vec![entries]).await
    }

    /// Stores several string keys only if none of them exists.
    pub async fn msetnx<K: Into<String>, V: Into<Value>>(
        &self,
        values: impl IntoIterator<Item = (K, V)>,
        ttl: Option<Duration>,
    ) -> Result<bool> {
        let entries = entries(values, ttl)?;
        self.call(Write, "msetnx", vec![entries]).await
    }

    /// Deletes several *string* keys in one write. Returns the number of
    /// distinct keys given, existing or not.
    pub async fn mdelete(&self, keys: &[&str]) -> Result<i64> {
        self.call(Write, "mdelete", vec![json!(keys)]).await
    }

    /// Applies `set` and `delete` operations in one atomic write; returns how many.
    pub async fn batch(&self, operations: Vec<Operation>) -> Result<i64> {
        let operations: Vec<Json> = operations.into_iter().map(Operation::json).collect::<Result<_>>()?;
        self.call(Write, "batch", vec![json!(operations)]).await
    }

    /// Every stored record of this namespace in one answer. Prefer
    /// [`Client::get_all_keys_page`].
    pub async fn get_all_keys(&self) -> Result<Vec<KeyEntry>> {
        self.call(Read, "getAllKeys", vec![]).await
    }

    /// One page of stored records of every type. A hash is one record per field.
    pub async fn get_all_keys_page(&self, options: KeyPageOptions) -> Result<KeyPage> {
        let mut page: Json = self.call(Read, "getAllKeysPage", vec![options.json()]).await?;
        Ok(KeyPage { cursor: cursor(&mut page), entries: take(&mut page, "entries")? })
    }
}

/// Counters.
impl Client {
    /// Adds 1 to an integer counter (missing counts as 0); returns the new value.
    pub async fn incr(&self, key: &str) -> Result<i64> {
        self.call(Write, "incr", vec![json!(key)]).await
    }

    /// Subtracts 1 from an integer counter; returns the new value.
    pub async fn decr(&self, key: &str) -> Result<i64> {
        self.call(Write, "decr", vec![json!(key)]).await
    }

    /// Adds to an integer counter; returns the new value.
    pub async fn incrby(&self, key: &str, amount: i64) -> Result<i64> {
        self.call(Write, "incrby", vec![json!(key), json!(amount)]).await
    }

    /// Subtracts from an integer counter; returns the new value.
    pub async fn decrby(&self, key: &str, amount: i64) -> Result<i64> {
        self.call(Write, "decrby", vec![json!(key), json!(amount)]).await
    }
}

/// Hashes.
impl Client {
    /// Stores one hash field. Each field has its own expiry.
    pub async fn hset(&self, name: &str, field: &str, value: impl Into<Value>, ttl: Option<Duration>) -> Result<()> {
        let value = value.into().to_wire()?;
        self.call(Write, "hset", vec![json!(name), json!(field), value, ttl_options(ttl)]).await
    }

    /// One hash field, or `None`.
    pub async fn hget(&self, name: &str, field: &str) -> Result<Option<Value>> {
        self.call(Read, "hget", vec![json!(name), json!(field)]).await
    }

    /// Deletes one hash field. Returns whether it existed.
    pub async fn hdel(&self, name: &str, field: &str) -> Result<bool> {
        self.call(Write, "hdel", vec![json!(name), json!(field)]).await
    }

    /// The whole hash, empty if it does not exist.
    pub async fn hgetall(&self, name: &str) -> Result<Object> {
        self.call(Read, "hgetall", vec![json!(name)]).await
    }

    /// Several hash fields, `None` for the missing ones.
    pub async fn hmget(&self, name: &str, fields: &[&str]) -> Result<Vec<Option<Value>>> {
        self.call(Read, "hmget", vec![json!(name), json!(fields)]).await
    }

    /// Stores several hash fields in one atomic write; returns how many.
    pub async fn hmset<K: Into<String>, V: Into<Value>>(
        &self,
        name: &str,
        fields: impl IntoIterator<Item = (K, V)>,
        ttl: Option<Duration>,
    ) -> Result<i64> {
        let fields = object(fields)?;
        self.call(Write, "hmset", vec![json!(name), fields, ttl_options(ttl)]).await
    }

    /// Whether the hash has this field.
    pub async fn hexists(&self, name: &str, field: &str) -> Result<bool> {
        self.call(Read, "hexists", vec![json!(name), json!(field)]).await
    }

    /// The number of fields.
    pub async fn hlen(&self, name: &str) -> Result<i64> {
        self.call(Read, "hlen", vec![json!(name)]).await
    }

    /// The field names.
    pub async fn hkeys(&self, name: &str) -> Result<Vec<String>> {
        self.call(Read, "hkeys", vec![json!(name)]).await
    }

    /// The field values.
    pub async fn hvals(&self, name: &str) -> Result<Vec<Value>> {
        self.call(Read, "hvals", vec![json!(name)]).await
    }

    /// Adds to an integer hash field; returns the new value.
    pub async fn hincrby(&self, name: &str, field: &str, amount: i64) -> Result<i64> {
        self.call(Write, "hincrby", vec![json!(name), json!(field), json!(amount)]).await
    }
}

/// Sorted sets.
impl Client {
    /// Adds a member or changes its score. Each member has its own expiry.
    pub async fn zset(&self, name: &str, member: &str, score: f64, ttl: Option<Duration>) -> Result<()> {
        let score = Value::Float(score).to_wire()?;
        self.call(Write, "zset", vec![json!(name), json!(member), score, ttl_options(ttl)]).await
    }

    /// The member's score, or `None`.
    pub async fn zget(&self, name: &str, member: &str) -> Result<Option<f64>> {
        self.call(Read, "zget", vec![json!(name), json!(member)]).await
    }

    /// The same as [`Client::zget`].
    pub async fn zscore(&self, name: &str, member: &str) -> Result<Option<f64>> {
        self.call(Read, "zscore", vec![json!(name), json!(member)]).await
    }

    /// Removes a member. Returns whether it existed.
    pub async fn zdel(&self, name: &str, member: &str) -> Result<bool> {
        self.call(Write, "zdel", vec![json!(name), json!(member)]).await
    }

    /// The same as [`Client::zdel`].
    pub async fn zrem(&self, name: &str, member: &str) -> Result<bool> {
        self.call(Write, "zrem", vec![json!(name), json!(member)]).await
    }

    /// Members by rank, lowest score first; both ends inclusive, negative counts from the end.
    pub async fn zrange(&self, name: &str, start: i64, stop: i64) -> Result<Vec<String>> {
        self.call(Read, "zrange", vec![json!(name), json!(start), json!(stop)]).await
    }

    /// [`Client::zrange`] with scores.
    pub async fn zrange_with_scores(&self, name: &str, start: i64, stop: i64) -> Result<Vec<(String, f64)>> {
        self.call(Read, "zrange", vec![json!(name), json!(start), json!(stop), json!({ "withScores": true })]).await
    }

    /// Members by rank, highest score first.
    pub async fn zrevrange(&self, name: &str, start: i64, stop: i64) -> Result<Vec<String>> {
        self.call(Read, "zrevrange", vec![json!(name), json!(start), json!(stop)]).await
    }

    /// [`Client::zrevrange`] with scores.
    pub async fn zrevrange_with_scores(&self, name: &str, start: i64, stop: i64) -> Result<Vec<(String, f64)>> {
        self.call(Read, "zrevrange", vec![json!(name), json!(start), json!(stop), json!({ "withScores": true })]).await
    }

    /// Members by score, lowest first.
    pub async fn zrangebyscore(&self, name: &str, range: ScoreRange) -> Result<Vec<String>> {
        self.call(Read, "zrangebyscore", vec![json!(name), json!(range.min), json!(range.max), range.json(false)]).await
    }

    /// [`Client::zrangebyscore`] with scores.
    pub async fn zrangebyscore_with_scores(&self, name: &str, range: ScoreRange) -> Result<Vec<(String, f64)>> {
        self.call(Read, "zrangebyscore", vec![json!(name), json!(range.min), json!(range.max), range.json(true)]).await
    }

    /// Members by score, highest first.
    pub async fn zrevrangebyscore(&self, name: &str, range: ScoreRange) -> Result<Vec<String>> {
        self.call(Read, "zrevrangebyscore", vec![json!(name), json!(range.max), json!(range.min), range.json(false)]).await
    }

    /// [`Client::zrevrangebyscore`] with scores.
    pub async fn zrevrangebyscore_with_scores(&self, name: &str, range: ScoreRange) -> Result<Vec<(String, f64)>> {
        self.call(Read, "zrevrangebyscore", vec![json!(name), json!(range.max), json!(range.min), range.json(true)]).await
    }

    /// The 0-based rank by ascending score, or `None`.
    pub async fn zrank(&self, name: &str, member: &str) -> Result<Option<i64>> {
        self.call(Read, "zrank", vec![json!(name), json!(member)]).await
    }

    /// The 0-based rank by descending score, or `None`.
    pub async fn zrevrank(&self, name: &str, member: &str) -> Result<Option<i64>> {
        self.call(Read, "zrevrank", vec![json!(name), json!(member)]).await
    }

    /// The number of members.
    pub async fn zcard(&self, name: &str) -> Result<i64> {
        self.call(Read, "zcard", vec![json!(name)]).await
    }

    /// The number of members in a score range.
    pub async fn zcount(&self, name: &str, range: ScoreRange) -> Result<i64> {
        self.call(Read, "zcount", vec![json!(name), json!(range.min), json!(range.max)]).await
    }

    /// Adds to a member's score (a missing member starts at 0); returns the new score.
    pub async fn zincrby(&self, name: &str, member: &str, amount: f64) -> Result<f64> {
        let amount = Value::Float(amount).to_wire()?;
        self.call(Write, "zincrby", vec![json!(name), json!(member), amount]).await
    }

    /// Removes the members in a score range; returns how many.
    pub async fn zremrangebyscore(&self, name: &str, range: ScoreRange) -> Result<i64> {
        self.call(Write, "zremrangebyscore", vec![json!(name), json!(range.min), json!(range.max)]).await
    }
}

/// Conditional writes and rate limits.
impl Client {
    /// Applies all operations, or none of them if a check fails.
    pub async fn atomic(&self, checks: Vec<Check>, operations: Vec<Operation>) -> Result<AtomicResult> {
        let checks: Vec<Json> = checks.into_iter().map(Check::json).collect::<Result<_>>()?;
        let operations: Vec<Json> = operations.into_iter().map(Operation::json).collect::<Result<_>>()?;
        let mut answer: Json = self.call(Write, "atomic", vec![json!({ "checks": checks, "operations": operations })]).await?;
        Ok(AtomicResult {
            ok: take(&mut answer, "ok")?,
            failed_check: answer.get("failedCheck").and_then(Json::as_u64).and_then(|index| usize::try_from(index).ok()),
            results: take(&mut answer, "results")?,
        })
    }

    /// Stores `value` only if the key currently equals `expected`, where `None`
    /// means that it does not exist. Returns whether it was stored.
    pub async fn cas(&self, key: &str, expected: Option<Value>, value: impl Into<Value>, ttl: Option<Duration>) -> Result<bool> {
        let expected = expected.map_or_else(|| Ok(undefined()), |value| value.to_wire())?;
        let value = value.into().to_wire()?;
        self.call(Write, "cas", vec![json!(key), expected, value, ttl_options(ttl)]).await
    }

    /// Counts a request against a token-bucket limit. A refused one changes nothing.
    pub async fn rate_limit(&self, key: &str, limit: RateLimit) -> Result<RateLimitResult> {
        let mut answer: Json = self.call(Write, "rateLimit", vec![json!(key), limit.json()]).await?;
        let wait = |left: i64| u64::try_from(left).ok().map(Duration::from_millis);
        Ok(RateLimitResult {
            allowed: take(&mut answer, "allowed")?,
            limit: take(&mut answer, "limit")?,
            remaining: take(&mut answer, "remaining")?,
            retry_after: wait(take(&mut answer, "retryAfter")?),
            reset_after: wait(take(&mut answer, "resetAfter")?).unwrap_or_default(),
        })
    }
}

/// Lists.
impl Client {
    /// Puts values at the head, one after the other (the last one ends up first); returns the length.
    pub async fn lpush<V: Into<Value>>(&self, name: &str, items: impl IntoIterator<Item = V>) -> Result<i64> {
        let items = values(items)?;
        self.call(Write, "lpush", vec![json!(name), items]).await
    }

    /// Puts values at the tail; returns the length.
    pub async fn rpush<V: Into<Value>>(&self, name: &str, items: impl IntoIterator<Item = V>) -> Result<i64> {
        let items = values(items)?;
        self.call(Write, "rpush", vec![json!(name), items]).await
    }

    /// Removes and returns the first value, or `None`.
    pub async fn lpop(&self, name: &str) -> Result<Option<Value>> {
        self.call(Write, "lpop", vec![json!(name)]).await
    }

    /// Removes and returns the last value, or `None`.
    pub async fn rpop(&self, name: &str) -> Result<Option<Value>> {
        self.call(Write, "rpop", vec![json!(name)]).await
    }

    /// Values from `start` to `stop`, both inclusive; negative counts from the end.
    pub async fn lrange(&self, name: &str, start: i64, stop: i64) -> Result<Vec<Value>> {
        self.call(Read, "lrange", vec![json!(name), json!(start), json!(stop)]).await
    }

    /// The length of the list.
    pub async fn llen(&self, name: &str) -> Result<i64> {
        self.call(Read, "llen", vec![json!(name)]).await
    }

    /// The value at an index, or `None`.
    pub async fn lindex(&self, name: &str, index: i64) -> Result<Option<Value>> {
        self.call(Read, "lindex", vec![json!(name), json!(index)]).await
    }
}

/// Sets.
impl Client {
    /// Adds members; returns how many were new.
    pub async fn sadd<V: Into<Value>>(&self, name: &str, members: impl IntoIterator<Item = V>) -> Result<i64> {
        let members = values(members)?;
        self.call(Write, "sadd", vec![json!(name), members]).await
    }

    /// Removes members; returns how many existed.
    pub async fn srem<V: Into<Value>>(&self, name: &str, members: impl IntoIterator<Item = V>) -> Result<i64> {
        let members = values(members)?;
        self.call(Write, "srem", vec![json!(name), members]).await
    }

    /// The members.
    pub async fn smembers(&self, name: &str) -> Result<Vec<Value>> {
        self.call(Read, "smembers", vec![json!(name)]).await
    }

    /// Whether the value is a member.
    pub async fn sismember(&self, name: &str, member: impl Into<Value>) -> Result<bool> {
        let member = member.into().to_wire()?;
        self.call(Read, "sismember", vec![json!(name), member]).await
    }

    /// The number of members.
    pub async fn scard(&self, name: &str) -> Result<i64> {
        self.call(Read, "scard", vec![json!(name)]).await
    }
}

/// Bits, and sets that count exactly (the server's `pf` operations).
impl Client {
    /// Sets one bit of a string key; returns the previous bit.
    pub async fn setbit(&self, key: &str, offset: u32, bit: bool) -> Result<bool> {
        self.call(Write, "setbit", vec![json!(key), json!(offset), json!(u8::from(bit))]).await
    }

    /// One bit of a string key.
    pub async fn getbit(&self, key: &str, offset: u32) -> Result<bool> {
        self.call(Read, "getbit", vec![json!(key), json!(offset)]).await
    }

    /// The number of bits that are 1.
    pub async fn bitcount(&self, key: &str) -> Result<i64> {
        self.call(Read, "bitcount", vec![json!(key)]).await
    }

    /// Combines string keys bit by bit into `destination`; returns its length
    /// in bytes. The operation is `AND`, `OR` or `XOR`.
    pub async fn bitop(&self, operation: &str, destination: &str, keys: &[&str]) -> Result<i64> {
        self.call(Write, "bitop", vec![json!(operation), json!(destination), json!(keys)]).await
    }

    /// Runs operations on single bits, one result each.
    pub async fn bitfield(&self, key: &str, operations: &[BitOperation]) -> Result<Vec<i64>> {
        let operations: Vec<Json> = operations.iter().map(|operation| operation.json()).collect();
        self.call(Write, "bitfield", vec![json!(key), json!(operations)]).await
    }

    /// Adds values; returns whether any was new.
    pub async fn pfadd<V: Into<Value>>(&self, key: &str, items: impl IntoIterator<Item = V>) -> Result<bool> {
        let items = values(items)?;
        self.call(Write, "pfadd", vec![json!(key), items]).await
    }

    /// The number of distinct values in the keys together.
    pub async fn pfcount(&self, keys: &[&str]) -> Result<i64> {
        self.call(Read, "pfcount", vec![json!(keys)]).await
    }

    /// Adds the values of `sources` to `destination`; returns its number of values.
    pub async fn pfmerge(&self, destination: &str, sources: &[&str]) -> Result<i64> {
        self.call(Write, "pfmerge", vec![json!(destination), json!(sources)]).await
    }
}

/// Geospatial.
impl Client {
    /// Adds places; returns how many were new.
    pub async fn geoadd(&self, key: &str, places: &[GeoMember]) -> Result<i64> {
        let place = |p: &GeoMember| {
            object([("longitude", Value::Float(p.longitude)), ("latitude", Value::Float(p.latitude)), ("member", p.member.as_str().into())])
        };
        let places: Vec<Json> = places.iter().map(place).collect::<Result<_>>()?;
        self.call(Write, "geoadd", vec![json!(key), json!(places)]).await
    }

    /// The distance between two members, or `None` if one is missing.
    pub async fn geodist(&self, key: &str, first: &str, second: &str, unit: GeoUnit) -> Result<Option<f64>> {
        self.call(Read, "geodist", vec![json!(key), json!(first), json!(second), json!(unit.name())]).await
    }

    /// The members within a radius, not sorted by distance.
    pub async fn geosearch(&self, key: &str, longitude: f64, latitude: f64, radius: f64, unit: GeoUnit) -> Result<Vec<String>> {
        self.call(Read, "geosearch", vec![json!(key), json!(longitude), json!(latitude), json!(radius), json!(unit.name())]).await
    }
}

/// Streams.
impl Client {
    /// Appends an entry with an ID made by the server; returns the ID.
    pub async fn xadd<K: Into<String>, V: Into<Value>>(&self, key: &str, fields: impl IntoIterator<Item = (K, V)>) -> Result<String> {
        self.xadd_id(key, "*", fields).await
    }

    /// Appends an entry with this ID, which must be above the last one.
    pub async fn xadd_id<K: Into<String>, V: Into<Value>>(
        &self,
        key: &str,
        id: &str,
        fields: impl IntoIterator<Item = (K, V)>,
    ) -> Result<String> {
        let fields = object(fields)?;
        self.call(Write, "xadd", vec![json!(key), fields, json!(id)]).await
    }

    /// Entries from `start` to `end` (`-` and `+` for all), both inclusive
    /// unless prefixed with `(`.
    pub async fn xrange(&self, key: &str, start: &str, end: &str, count: Option<u32>) -> Result<Vec<StreamEntry>> {
        let mut args = vec![json!(key), json!(start), json!(end)];
        args.extend(count.map(Json::from));
        self.call(Read, "xrange", args).await
    }

    /// Entries after the given ID of each stream. Never waits; streams without
    /// new entries are left out.
    pub async fn xread(&self, streams: &[(&str, &str)], count: Option<u32>) -> Result<BTreeMap<String, Vec<StreamEntry>>> {
        let mut args = vec![object(streams.iter().copied())?];
        args.extend(count.map(Json::from));
        let answer: Vec<Json> = self.call(Read, "xread", args).await?;
        answer.into_iter().map(|mut stream| Ok((take(&mut stream, "key")?, take(&mut stream, "entries")?))).collect()
    }
}

/// JSON documents.
impl Client {
    /// Stores a document, or the part of it at a dotted path such as `$.user.name` (`$` is all of it).
    pub async fn jsonset(&self, key: &str, path: &str, value: impl Into<Value>) -> Result<()> {
        let value = value.into().to_wire()?;
        self.call(Write, "jsonset", vec![json!(key), value, json!(path)]).await
    }

    /// A document or a part of it, or `None`.
    pub async fn jsonget(&self, key: &str, path: &str) -> Result<Option<Value>> {
        self.call(Read, "jsonget", vec![json!(key), json!(path)]).await
    }

    /// Deletes a document or a part of it. Returns whether it existed.
    pub async fn jsondel(&self, key: &str, path: &str) -> Result<bool> {
        self.call(Write, "jsondel", vec![json!(key), json!(path)]).await
    }
}

/// Everything else.
impl Client {
    /// Counters and latencies of the whole server, not only of this namespace.
    pub async fn stats(&self) -> Result<Object> {
        self.call(Read, "stats", vec![]).await
    }

    /// Deletes every key of this namespace. Other namespaces are not touched.
    pub async fn flush(&self) -> Result<()> {
        self.call(Write, "flush", vec![]).await
    }

    /// The same as [`Client::flush`].
    pub async fn flushall(&self) -> Result<()> {
        self.call(Write, "flushall", vec![]).await
    }

    /// Calls a server operation by its own name, for operations newer than this
    /// client. Always treated as a write.
    pub async fn execute(&self, action: &str, args: Vec<Value>) -> Result<Option<Value>> {
        let args = args.iter().map(Value::to_wire).collect::<Result<_>>()?;
        self.call(Write, action, args).await
    }
}
