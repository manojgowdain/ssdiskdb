//! What keeps Redis commands atomic for other Redis connections (step 18.8).
//!
//! Some commands are several engine operations (`APPEND` reads, then writes). Until 18.8 one
//! lock let a single command run at a time, on every connection. Now a command whose keys are
//! known shares the gate and locks only those keys: commands on other keys run at the same
//! time, and so do reads of one key. Everything else (`EXEC`, `WATCH`, `SCAN`, commands that
//! read one key and write another) still has the gate to itself.
use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
use tokio::sync::{RwLock, RwLockReadGuard, RwLockWriteGuard};

const SHARDS: usize = 1024;

pub(super) struct Gate {
    all: RwLock<()>,
    keys: Box<[RwLock<()>]>,
}

impl Default for Gate {
    fn default() -> Self {
        Self {
            all: RwLock::default(),
            keys: (0..SHARDS).map(|_| RwLock::default()).collect(),
        }
    }
}

/// Lets go when it is dropped. Fields are dropped in order: the keys first.
#[must_use = "the command is unprotected as soon as this is dropped"]
pub(super) struct Pass<'a> {
    _reads: Vec<RwLockReadGuard<'a, ()>>,
    _writes: Vec<RwLockWriteGuard<'a, ()>>,
    _shared: Option<RwLockReadGuard<'a, ()>>,
    _alone: Option<RwLockWriteGuard<'a, ()>>,
}

impl Gate {
    /// Waits until no other command runs.
    pub(super) async fn alone(&self) -> Pass<'_> {
        Pass {
            _reads: vec![],
            _writes: vec![],
            _shared: None,
            _alone: Some(self.all.write().await),
        }
    }

    /// Waits for `keys` (as stored). Shards are taken in ascending order, each once, so two
    /// commands never wait for each other in a circle.
    pub(super) async fn keys(&self, keys: &[String], read: bool) -> Pass<'_> {
        let shared = Some(self.all.read().await);
        let hasher = BuildHasherDefault::<DefaultHasher>::default();
        let mut shards: Vec<usize> = keys
            .iter()
            .map(|key| (hasher.hash_one(key) % SHARDS as u64) as usize)
            .collect();
        shards.sort_unstable();
        shards.dedup();
        let (mut reads, mut writes) = (vec![], vec![]);
        for shard in shards {
            if read {
                reads.push(self.keys[shard].read().await);
            } else {
                writes.push(self.keys[shard].write().await);
            }
        }
        Pass {
            _reads: reads,
            _writes: writes,
            _shared: shared,
            _alone: None,
        }
    }
}

/// The arguments of `name` that are keys, or `None` when the command must run alone.
pub(super) fn keys<'a>(name: &str, args: &'a [Vec<u8>]) -> Option<Vec<&'a Vec<u8>>> {
    match name {
        "APPEND" | "BITCOUNT" | "DECR" | "DECRBY" | "EXPIRE" | "EXPIREAT" | "EXPIRETIME"
        | "GEOADD" | "GEODIST" | "GEOPOS" | "GET" | "GETBIT" | "GETDEL" | "GETEX" | "GETRANGE"
        | "GETSET" | "HDEL" | "HEXISTS" | "HGET" | "HGETALL" | "HINCRBY" | "HINCRBYFLOAT"
        | "HKEYS" | "HLEN" | "HMGET" | "HMSET" | "HRANDFIELD" | "HSET" | "HSETNX" | "HSTRLEN"
        | "HVALS" | "INCR" | "INCRBY" | "INCRBYFLOAT" | "JSON.DEL" | "JSON.GET" | "JSON.SET"
        | "LINDEX" | "LINSERT" | "LLEN" | "LPOP" | "LPOS" | "LPUSH" | "LPUSHX" | "LRANGE"
        | "LREM" | "LSET" | "LTRIM" | "PERSIST" | "PEXPIRE" | "PEXPIREAT" | "PEXPIRETIME"
        | "PFADD" | "PSETEX" | "PTTL" | "RPOP" | "RPUSH" | "RPUSHX" | "SADD" | "SCARD" | "SET"
        | "SETBIT" | "SETEX" | "SETNX" | "SETRANGE" | "SISMEMBER" | "SMEMBERS" | "SMISMEMBER"
        | "SPOP" | "SRANDMEMBER" | "SREM" | "STRLEN" | "TTL" | "TYPE" | "XADD" | "XDEL"
        | "XLEN" | "XRANGE" | "XREVRANGE" | "XTRIM" | "ZADD" | "ZCARD" | "ZCOUNT" | "ZINCRBY"
        | "ZLEXCOUNT" | "ZMSCORE" | "ZPOPMAX" | "ZPOPMIN" | "ZRANDMEMBER" | "ZRANGE"
        | "ZRANGEBYLEX" | "ZRANGEBYSCORE" | "ZRANK" | "ZREM" | "ZREMRANGEBYLEX"
        | "ZREMRANGEBYRANK" | "ZREMRANGEBYSCORE" | "ZREVRANGE" | "ZREVRANGEBYSCORE"
        | "ZREVRANK" | "ZSCORE" => args.first().map(|key| vec![key]),
        "DEL" | "EXISTS" | "MGET" | "PFCOUNT" | "TOUCH" | "UNLINK" => {
            (!args.is_empty()).then(|| args.iter().collect())
        }
        "MSET" | "MSETNX" => (!args.is_empty()).then(|| args.iter().step_by(2).collect()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::time::timeout;

    fn names(keys: &[&str]) -> Vec<String> {
        keys.iter().map(|k| k.to_string()).collect()
    }

    #[tokio::test]
    async fn only_commands_that_touch_a_key_wait_for_it() {
        let gate = Gate::default();
        let quick = Duration::from_millis(30);
        let (a, b) = (names(&["a"]), names(&["b"]));
        let write = gate.keys(&a, false).await;
        assert!(timeout(quick, gate.keys(&b, false)).await.is_ok());
        assert!(timeout(quick, gate.keys(&a, true)).await.is_err());
        assert!(
            timeout(quick, gate.keys(&names(&["b", "a"]), false))
                .await
                .is_err()
        );
        assert!(timeout(quick, gate.alone()).await.is_err());
        drop(write);
        let read = gate.keys(&a, true).await;
        assert!(timeout(quick, gate.keys(&a, true)).await.is_ok());
        assert!(timeout(quick, gate.keys(&a, false)).await.is_err());
        drop(read);
        let alone = gate.alone().await;
        assert!(timeout(quick, gate.keys(&b, true)).await.is_err());
        drop(alone);
        assert!(timeout(quick, gate.alone()).await.is_ok());
    }

    #[test]
    fn keys_of_commands() {
        let args: Vec<Vec<u8>> = [b"a", b"1", b"b", b"2"].map(|a| a.to_vec()).into();
        let of = |name| keys(name, &args).map(|k| k.len());
        assert_eq!(of("GET"), Some(1));
        assert_eq!(of("MSET"), Some(2));
        assert_eq!(of("DEL"), Some(4));
        // Two different keys, or the whole namespace: alone.
        for name in ["RENAME", "LMOVE", "SUNIONSTORE", "FLUSHALL", "SCAN", "EVAL"] {
            assert_eq!(of(name), None, "{name}");
        }
        assert!(keys("GET", &[]).is_none());
    }
}
