//! Explicit namespace transformations for remote operation arguments.
use ssdb_core::{
    core::{Core, CoreError, Result},
    keys,
    value::Value,
};
use ssdb_storage::Storage;

fn invalid() -> CoreError {
    CoreError::Type("Invalid operation arguments".into())
}
fn text(value: &Value) -> Result<&str> {
    match value {
        Value::String(s) => Ok(s),
        _ => Err(invalid()),
    }
}
fn array(value: &mut Value) -> Result<&mut Vec<Value>> {
    match value {
        Value::Array(a) => Ok(a),
        _ => Err(invalid()),
    }
}
fn object(value: &mut Value) -> Result<&mut Vec<(String, Value)>> {
    match value {
        Value::Object(o) => Ok(o),
        _ => Err(invalid()),
    }
}
fn argument(args: &mut [Value], i: usize) -> Result<&mut Value> {
    args.get_mut(i).ok_or_else(invalid)
}

/// An authenticated namespace; all keys start with a separately escaped server ID.
pub struct Scope {
    prefix: String,
    id: String,
    /// The API key's scopes (step 13.2): checked on every key.
    rules: crate::access::Rules,
}
impl Scope {
    /// Create from the authenticated server ID.
    pub fn new(id: &str) -> Self {
        Self {
            prefix: keys::server_namespace_prefix(id),
            id: id.into(),
            rules: crate::access::Rules::full(),
        }
    }
    /// The namespace of an authenticated caller, with its scopes.
    pub fn for_caller(caller: &crate::access::Caller) -> Self {
        Self {
            rules: caller.rules.clone(),
            ..Self::new(&caller.id)
        }
    }
    /// The namespace prefix of this server ID.
    pub fn prefix(&self) -> &str {
        &self.prefix
    }
    /// Prefix a logical key.
    pub fn key(&self, key: &str) -> String {
        format!("{}{key}", self.prefix)
    }
    /// Strip the scoped prefix from a raw storage key, rejecting foreign keys.
    pub fn raw_key(&self, key: &str) -> Option<String> {
        let parsed = keys::parse_storage_key(key)?;
        let name = parsed.name.strip_prefix(&self.prefix)?;
        Some(keys::storage_key(
            &parsed.kind,
            name,
            parsed.field.as_deref(),
        ))
    }
    fn scope(&self, value: &mut Value) -> Result<()> {
        let key = text(value)?;
        self.rules.check_key(key)?;
        *value = Value::String(self.key(key));
        Ok(())
    }
    /// Remove the namespace from returned stream keys.
    pub fn stream_result(&self, mut result: Value) -> Result<Value> {
        for entry in array(&mut result)? {
            let (_, key) = object(entry)?
                .iter_mut()
                .find(|(k, _)| k == "key")
                .ok_or_else(invalid)?;
            *key = Value::String(
                text(key)?
                    .strip_prefix(&self.prefix)
                    .ok_or_else(invalid)?
                    .into(),
            );
        }
        Ok(result)
    }
    fn scope_list(&self, value: &mut Value) -> Result<()> {
        for k in array(value)? {
            self.scope(k)?;
        }
        Ok(())
    }
    fn scope_entry(&self, value: &mut Value) -> Result<()> {
        let key = object(value)?
            .iter_mut()
            .find(|(k, _)| k == "key")
            .ok_or_else(invalid)?;
        self.scope(&mut key.1)
    }
    /// Scope regular operations, return false for operations requiring a namespace-aware implementation.
    pub fn arguments(&self, operation: &str, args: &mut [Value]) -> Result<bool> {
        match operation {
            "keys" | "scanKeys" | "scan" | "getAllKeys" | "getAllKeysPage" | "randomkey"
            | "dbsize" | "flush" | "flushall" => {
                self.rules.check_whole_namespace(operation)?;
                return Ok(false);
            }
            "stats" => self.rules.check_whole_namespace(operation)?,
            "rename" | "renamenx" => {
                self.scope(argument(args, 0)?)?;
                self.scope(argument(args, 1)?)?;
            }
            "mget" | "mdelete" | "pfcount" => self.scope_list(argument(args, 0)?)?,
            "mset" | "msetnx" => {
                for entry in array(argument(args, 0)?)? {
                    match entry {
                        Value::Array(a) => self.scope(argument(a, 0)?)?,
                        _ => self.scope_entry(entry)?,
                    }
                }
            }
            "batch" => {
                for entry in array(argument(args, 0)?)? {
                    self.scope_entry(entry)?;
                }
            }
            "atomic" => {
                for (key, entries) in object(argument(args, 0)?)? {
                    if key == "operations" || key == "checks" {
                        for entry in array(entries)? {
                            self.scope_entry(entry)?;
                        }
                    }
                }
            }
            "bitop" => {
                self.scope(argument(args, 1)?)?;
                self.scope_list(argument(args, 2)?)?;
            }
            "pfmerge" => {
                self.scope(argument(args, 0)?)?;
                self.scope_list(argument(args, 1)?)?;
            }
            "xread" => {
                for (key, _) in object(argument(args, 0)?)? {
                    self.rules.check_key(key)?;
                    *key = self.key(key);
                }
            }
            "get" | "set" | "setnx" | "getset" | "append" | "strlen" | "del" | "unlink"
            | "exists" | "expire" | "expireat" | "pexpire" | "ttl" | "pttl" | "persist"
            | "type" | "incr" | "decr" | "incrby" | "decrby" | "hset" | "hget" | "hdel"
            | "hgetall" | "hmget" | "hmset" | "hexists" | "hlen" | "hkeys" | "hvals"
            | "hincrby" | "zset" | "zget" | "zdel" | "zrem" | "zrange" | "zrank" | "zscore"
            | "zcard" | "zrevrange" | "zrangebyscore" | "zrevrangebyscore" | "zrevrank"
            | "zcount" | "zincrby" | "zremrangebyscore" | "cas" | "rateLimit" | "lpush"
            | "rpush" | "lpop" | "rpop" | "lrange" | "llen" | "lindex" | "sadd" | "srem"
            | "smembers" | "sismember" | "scard" | "setbit" | "getbit" | "bitcount"
            | "bitfield" | "pfadd" | "geoadd" | "geodist" | "geosearch" | "xadd" | "xrange"
            | "jsonset" | "jsonget" | "jsondel" => self.scope(argument(args, 0)?)?,
            _ => {
                return Err(CoreError::Type(format!(
                    "{operation} is not available to namespaced clients"
                )));
            }
        }
        Ok(true)
    }
    /// Enumerate only logical keys for the authenticated namespace.
    pub async fn keys<S: Storage>(&self, core: &Core<S>, pattern: &str) -> Result<Vec<String>> {
        core.keys_under(&self.prefix, pattern).await
    }
    /// Scope a string scan, rejecting a foreign cursor.
    pub async fn scan<S: Storage>(
        &self,
        core: &Core<S>,
        mut options: ssdb_core::scan::ScanOptions,
    ) -> Result<Value> {
        options.prefix = self.key(&options.prefix);
        if options
            .cursor
            .as_ref()
            .is_some_and(|c| !c.starts_with(&format!("s:{}", self.prefix)))
        {
            return Err(CoreError::Range("ERR invalid cursor".into()));
        }
        let mut result = core.scan(&options).await?;
        for item in &mut result.entries {
            item.key = item
                .key
                .strip_prefix(&self.prefix)
                .ok_or_else(invalid)?
                .into();
        }
        Ok(result.to_value())
    }
    /// Enumerate a namespace with a paginated logical scan.
    pub async fn scan_keys<S: Storage>(
        &self,
        core: &Core<S>,
        options: &ssdb_core::scan::ScanKeysOptions,
    ) -> Result<Value> {
        Ok(core
            .scan_keys_under(&self.prefix, options)
            .await?
            .to_value())
    }
    /// Enumerate all physical records visible within this namespace.
    pub async fn all<S: Storage>(&self, core: &Core<S>) -> Result<Value> {
        let rows = core.get_all_keys().await?;
        Ok(Value::Array(
            rows.into_iter()
                .filter_map(|mut row| {
                    row.key = self.raw_key(&row.key)?;
                    Some(row.to_value())
                })
                .collect(),
        ))
    }
    /// Page scoped raw records. The explicit prefix also handles a server ID named "all".
    pub async fn page<S: Storage>(
        &self,
        core: &Core<S>,
        mut options: ssdb_core::scan::KeyPageOptions,
    ) -> Result<Value> {
        options.namespace = None;
        if options
            .cursor
            .as_ref()
            .is_some_and(|c| !c.is_empty() && self.raw_key(c).is_none())
        {
            return Err(CoreError::Range("ERR invalid cursor".into()));
        }
        let mut result = core
            .get_all_keys_page_under(&options, Some(&self.prefix))
            .await?;
        for row in &mut result.entries {
            row.key = self.raw_key(&row.key).ok_or_else(invalid)?;
        }
        Ok(result.to_value())
    }
    /// Remove this namespace's records and derived indexes.
    pub async fn flush<S: Storage>(&self, core: &Core<S>) -> Result<()> {
        core.flush_namespace(&self.id).await
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    /// A search must not match the server ID that is part of every stored key.
    #[tokio::test]
    async fn page_search_ignores_the_server_id() {
        let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
            .await
            .unwrap();
        let scope = Scope::new("sdk-test");
        for key in ["a", "d"] {
            db.set(&scope.key(key), &Value::Null, &Default::default())
                .await
                .unwrap();
        }
        db.hset(&scope.key("app:user"), "Name", &Value::Null, None)
            .await
            .unwrap();
        for (search, expected) in [
            ("D", vec!["s:d"]),
            ("s:a", vec!["s:a"]),
            ("client", vec![]),
            ("sdk", vec![]),
            ("user:name", vec!["h:app%3Auser:Name"]),
        ] {
            let options = ssdb_core::scan::KeyPageOptions {
                search: Some(search.into()),
                ..Default::default()
            };
            let page = db
                .get_all_keys_page_under(&options, Some(&scope.prefix))
                .await
                .unwrap();
            let keys: Vec<_> = page
                .entries
                .iter()
                .map(|row| scope.raw_key(&row.key).unwrap())
                .collect();
            assert_eq!(keys, expected, "{search}");
        }
    }
    #[tokio::test]
    async fn namespaces() {
        let db = Core::open(ssdb_storage::MemStorage::new(), Default::default())
            .await
            .unwrap();
        let a = Scope::new("a:%");
        let b = Scope::new("b");
        for scope in [&a, &b] {
            let mut args = [Value::String("k".into()), Value::String("value".into())];
            scope.arguments("set", &mut args).unwrap();
            db.set(text(&args[0]).unwrap(), &args[1], &Default::default())
                .await
                .unwrap();
        }
        assert_eq!(a.keys(&db, "*").await.unwrap(), vec!["k"]);
        assert!(a.raw_key(&format!("s:{}", b.key("k"))).is_none());
        assert!(a.arguments("restore", &mut []).is_err());
        let mut args = [Value::String("client:b:k".into())];
        a.arguments("get", &mut args).unwrap();
        assert_ne!(text(&args[0]).unwrap(), b.key("k"));
        assert!(
            a.scan(
                &db,
                ssdb_core::scan::ScanOptions {
                    prefix: "".into(),
                    limit: 10.,
                    cursor: Some(format!("s:{}", b.key("k")))
                }
            )
            .await
            .is_err()
        );
        assert!(
            a.arguments("mset", &mut [Value::Array(vec![Value::Null])])
                .is_err()
        );
        let special = Scope::new("all");
        db.set(
            &special.key("k"),
            &Value::String("own".into()),
            &Default::default(),
        )
        .await
        .unwrap();
        let page = special.page(&db, Default::default()).await.unwrap();
        assert_eq!(
            page.to_wire().to_string(),
            r#"{"cursor":null,"entries":[{"key":"s:k","value":"own"}]}"#
        );
        a.flush(&db).await.unwrap();
        assert!(!db.exists(&a.key("k")).await.unwrap());
        assert!(db.exists(&b.key("k")).await.unwrap());
        assert!(db.exists(&special.key("k")).await.unwrap());
    }
}
