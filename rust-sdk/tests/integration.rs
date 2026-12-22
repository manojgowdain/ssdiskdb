//! Runs against the server at SSDISKDB_TEST_URL, over HTTP if
//! SSDISKDB_TEST_TRANSPORT is `http`. **Deletes everything in that namespace.**
//! Without the variable the test does nothing.
use serde::{Deserialize, Serialize};
use ssdiskdb::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    env,
    time::{Duration, SystemTime},
};

const MINUTE: Duration = Duration::from_secs(60);

fn options() -> Options {
    match env::var("SSDISKDB_TEST_TRANSPORT").as_deref() {
        Ok("http") => Options::new().transport(Transport::Http),
        Ok("https") => Options::new().transport(Transport::Https),
        _ => Options::new(),
    }
}

fn map<const N: usize>(entries: [(&str, Value); N]) -> BTreeMap<String, Value> {
    entries.into_iter().map(|(key, value)| (key.to_string(), value)).collect()
}

/// One test, because its parts share the namespace that each one empties first.
#[tokio::test(flavor = "multi_thread")]
async fn every_operation() -> Result<()> {
    let Some(url) = env::var("SSDISKDB_TEST_URL").ok().filter(|url| !url.is_empty()) else {
        eprintln!("SSDISKDB_TEST_URL is not set: integration tests skipped");
        return Ok(());
    };
    let db = Client::connect_with(&url, options()).await?;
    assert!(db.server_version().is_some());
    db.heartbeat().await?;
    db.flush().await?;
    values(&db).await?;
    db.flush().await?;
    keys(&db).await?;
    db.flush().await?;
    hashes_and_sorted_sets(&db).await?;
    lists_sets_and_bits(&db).await?;
    geo_streams_and_json(&db).await?;
    db.flush().await?;
    conditional_writes(&db).await?;
    concurrent_use(&db).await?;
    errors(&db, &url).await?;
    helpers(&db).await?;
    db.flushall().await?;
    assert_eq!(db.dbsize().await?, 0);
    Ok(())
}

async fn values(db: &Client) -> Result<()> {
    let all: Vec<Value> = vec![
        Value::Null,
        true.into(),
        42.into(),
        9_007_199_254_740_991_i64.into(),
        (-1.5).into(),
        0.1.into(),
        1e300.into(),
        "".into(),
        "héllo 🚀".into(),
        b"\x00\x01\xff".into(),
        Value::Array(vec![]),
        Value::Object(map([("a", vec![Value::Int(1), Value::Null].into())])),
        Value::Object(map([("$ssdb", "undefined".into())])),
        "漢".repeat(300_000).into(),
    ];
    for value in all {
        db.set("k", value.clone()).await?;
        assert_eq!(db.get("k").await?, Some(value));
    }
    #[derive(Serialize, Deserialize, PartialEq, Debug)]
    struct User {
        name: String,
    }
    let user = User { name: "Asha".into() };
    db.set_json("user", &user).await?;
    assert_eq!(db.get_as::<User>("user").await?, Some(user));
    assert_eq!(db.get("missing").await?, None);

    assert!(db.set_with("k", 1, SetOptions::new().ttl(MINUTE)).await?);
    assert!(!db.set_with("k", 2, SetOptions::new().if_not_exists()).await?);
    assert!(!db.set_with("none", 2, SetOptions::new().if_exists()).await?);
    assert!(db.set_with("k", 2, SetOptions::new().keep_ttl()).await?);
    assert!(matches!(db.ttl("k").await?, Some(Ttl::After(left)) if left <= MINUTE && !left.is_zero()));
    assert_eq!(db.set_get("k", 3, SetOptions::new()).await?, Some(2.into()));
    assert_eq!(db.set_get("new", 3, SetOptions::new()).await?, None);
    assert_eq!(db.getset("k", 4, None).await?, Some(3.into()));
    assert!(!db.setnx("k", 5, None).await?);
    assert!(db.setnx("k2", 5, Some(MINUTE)).await?);
    assert_eq!(db.append("text", "né").await?, 3);
    assert_eq!(db.strlen("text").await?, 3);
    assert_eq!((db.incr("n").await?, db.incrby("n", 5).await?), (1, 6));
    assert_eq!((db.decr("n").await?, db.decrby("n", 7).await?), (5, -2));
    Ok(())
}

async fn keys(db: &Client) -> Result<()> {
    assert_eq!(db.randomkey().await?, None);
    assert_eq!(db.mset([("a", 1), ("b", 2), ("c", 3)], None).await?, 3);
    assert!(!db.msetnx([("a", 9), ("z", 9)], None).await?);
    assert!(db.msetnx([("d", 4)], Some(MINUTE)).await?);
    assert_eq!(db.mget(&["a", "missing"]).await?, [Some(1.into()), None]);
    assert!(db.randomkey().await?.is_some());
    assert_eq!(db.keys("[a-z]").await?.len() + db.keys("?").await?.len(), 4);

    let mut seen = BTreeSet::new();
    let mut scan = db.scan_iter(ScanKeysOptions::new().matching("*").count(1));
    while let Some(key) = scan.next().await? {
        seen.insert(key);
    }
    assert_eq!(seen.into_iter().collect::<String>(), "abcd");
    let first = db.scan(ScanOptions::new().limit(3)).await?;
    assert_eq!(first.entries, [("a".into(), 1.into()), ("b".into(), 2.into()), ("c".into(), 3.into())]);
    let rest = db.scan(ScanOptions::new().limit(3).cursor(&first.cursor.unwrap())).await?;
    assert_eq!((rest.entries.len(), rest.cursor), (1, None));

    assert_eq!(db.get_all_keys().await?.len(), 4);
    let page = db.get_all_keys_page(KeyPageOptions::new().search("d").key_type("string")).await?;
    assert_eq!((page.cursor, page.entries.len(), page.entries[0].key.as_str()), (None, 1, "s:d"));
    assert!(page.entries[0].expires_at.is_some());

    assert!(db.expire("a", MINUTE).await? && db.pexpire("a", MINUTE).await?);
    assert!(db.persist("a").await? && !db.persist("a").await?);
    assert_eq!((db.ttl("a").await?, db.pttl("missing").await?), (Some(Ttl::Never), None));
    assert!(db.expireat("a", SystemTime::now() + MINUTE).await?);
    assert!(matches!(db.pttl("a").await?, Some(Ttl::After(_))));
    assert!(!db.expire("missing", MINUTE).await?);
    db.rename("a", "e").await?;
    assert!(!db.renamenx("e", "b").await?);
    assert!(db.renamenx("e", "a").await?);
    assert_eq!((db.key_type("a").await?.as_str(), db.key_type("e").await?.as_str()), ("string", "none"));
    assert_eq!(db.batch(vec![Operation::set("f", "x"), Operation::delete("a")]).await?, 2);
    assert!(db.exists("f").await? && !db.exists("a").await?);
    assert_eq!(db.mdelete(&["b", "c"]).await?, 2);
    assert!(db.del("d").await? && !db.unlink("d").await? && !db.del_type("f", "hash").await? && db.del_type("f", "string").await?);
    assert_eq!(db.dbsize().await?, 0);
    db.set_with("short", 1, SetOptions::new().ttl(Duration::from_millis(100))).await?;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(db.get("short").await?, None);
    assert!(!db.stats().await?.is_empty());
    Ok(())
}

async fn hashes_and_sorted_sets(db: &Client) -> Result<()> {
    db.hset("h", "a", 1, Some(MINUTE)).await?;
    assert_eq!(db.hmset("h", [("b", b"v")], None).await?, 1);
    assert_eq!(db.hget("h", "b").await?, Some(b"v".into()));
    assert_eq!(db.hget("h", "x").await?, None);
    assert_eq!(db.hgetall("h").await?, map([("a", 1.into()), ("b", b"v".into())]));
    assert!(db.hgetall("missing").await?.is_empty());
    assert_eq!(db.hmget("h", &["x", "a"]).await?, [None, Some(1.into())]);
    assert_eq!(db.hkeys("h").await?, ["a", "b"]);
    assert_eq!(db.hvals("h").await?, [1.into(), b"v".into()]);
    assert_eq!(db.hincrby("h", "a", 3).await?, 4);
    assert!(db.hexists("h", "a").await? && db.hdel("h", "a").await? && !db.hdel("h", "a").await?);
    assert_eq!(db.hlen("h").await?, 1);

    for (member, score) in [("a", 1.0), ("b", 2.5), ("c", 3.0)] {
        db.zset("z", member, score, None).await?;
    }
    let pair = |member: &str, score| (member.to_string(), score);
    assert_eq!(db.zrange("z", 0, -1).await?, ["a", "b", "c"]);
    assert_eq!(db.zrange_with_scores("z", 0, 0).await?, [pair("a", 1.0)]);
    assert_eq!(db.zrevrange("z", 0, 1).await?, ["c", "b"]);
    assert_eq!(db.zrevrange_with_scores("z", 0, 0).await?, [pair("c", 3.0)]);
    assert_eq!(db.zrangebyscore("z", ScoreRange::all().page(1, 1)).await?, ["b"]);
    assert_eq!(db.zrangebyscore_with_scores("z", ScoreRange::new(1, "(2.5")).await?, [pair("a", 1.0)]);
    assert_eq!(db.zrevrangebyscore("z", ScoreRange::new("(1", "+inf")).await?, ["c", "b"]);
    assert_eq!(db.zrevrangebyscore_with_scores("z", ScoreRange::new(2.5, 2.5)).await?, [pair("b", 2.5)]);
    assert_eq!((db.zget("z", "b").await?, db.zscore("z", "x").await?), (Some(2.5), None));
    assert_eq!((db.zrank("z", "a").await?, db.zrevrank("z", "a").await?, db.zrank("z", "x").await?), (Some(0), Some(2), None));
    assert_eq!((db.zcard("z").await?, db.zcount("z", ScoreRange::new(2, 3)).await?), (3, 2));
    assert_eq!(db.zincrby("z", "a", 0.5).await?, 1.5);
    assert!(db.zdel("z", "a").await? && !db.zrem("z", "a").await?);
    assert_eq!(db.zremrangebyscore("z", ScoreRange::all()).await?, 2);
    Ok(())
}

async fn lists_sets_and_bits(db: &Client) -> Result<()> {
    assert_eq!(db.rpush("l", [Value::from("x"), 1.into()]).await?, 2);
    assert_eq!(db.lpush("l", ["b", "a"]).await?, 4);
    assert_eq!(db.lrange("l", 0, 1).await?, ["a".into(), "b".into()]);
    assert_eq!((db.lindex("l", -1).await?, db.lindex("l", 9).await?), (Some(1.into()), None));
    assert_eq!((db.lpop("l").await?, db.rpop("l").await?), (Some("a".into()), Some(1.into())));
    assert_eq!((db.llen("l").await?, db.lpop("missing").await?), (2, None));

    assert_eq!(db.sadd("s", ["x", "y", "x"]).await?, 2);
    assert_eq!(db.srem("s", ["y", "z"]).await?, 1);
    assert_eq!((db.smembers("s").await?, db.scard("s").await?), (vec!["x".into()], 1));
    assert!(db.sismember("s", "x").await? && !db.sismember("s", "y").await?);

    assert!(!db.setbit("bits", 7, true).await? && db.getbit("bits", 7).await?);
    assert_eq!(db.get("bits").await?, Some(b"\x01".into()));
    assert_eq!(db.bitcount("bits").await?, 1);
    assert_eq!(db.bitop("OR", "all", &["bits", "missing"]).await?, 1);
    let operations = [BitOperation::Get(7), BitOperation::Set(0, true), BitOperation::Get(0)];
    assert_eq!(db.bitfield("bits", &operations).await?, [1, 0, 1]);
    assert!(db.pfadd("p", [1, 2]).await? && !db.pfadd("p", [1]).await?);
    db.pfadd("q", [2, 3]).await?;
    assert_eq!((db.pfcount(&["p", "q"]).await?, db.pfmerge("r", &["p", "q"]).await?), (3, 3));
    Ok(())
}

async fn geo_streams_and_json(db: &Client) -> Result<()> {
    let places = [GeoMember::new(77.5946, 12.9716, "blr"), GeoMember::new(78.4867, 17.385, "hyd")];
    assert_eq!(db.geoadd("g", &places).await?, 2);
    assert!(db.geodist("g", "blr", "hyd", GeoUnit::Kilometers).await?.is_some_and(|km| (480.0..520.0).contains(&km)));
    assert_eq!(db.geodist("g", "blr", "x", GeoUnit::Meters).await?, None);
    assert_eq!(db.geosearch("g", 77.6, 12.97, 50.0, GeoUnit::Miles).await?, ["blr"]);

    assert_eq!(db.xadd_id("x", "1-1", [("n", 1)]).await?, "1-1");
    let second = db.xadd("x", [("n", 2)]).await?;
    let entries = db.xrange("x", "-", "+", None).await?;
    assert_eq!(entries[0], StreamEntry { id: "1-1".into(), fields: map([("n", 1.into())]) });
    assert_eq!((entries.len(), entries[1].id.as_str()), (2, second.as_str()));
    let read = db.xread(&[("x", "1-1"), ("none", "0")], Some(10)).await?;
    assert_eq!(read, BTreeMap::from([("x".to_string(), entries[1..].to_vec())]));

    db.jsonset("j", "$", Value::Object(map([("a", Value::Object(map([("b", 1.into())])))]))).await?;
    db.jsonset("j", "$.a.c", "new").await?;
    assert_eq!((db.jsonget("j", "$.a.b").await?, db.jsonget("j", "$.x").await?), (Some(1.into()), None));
    assert!(db.jsondel("j", "$.a.b").await? && db.jsondel("j", "$").await? && !db.jsondel("j", "$").await?);
    Ok(())
}

async fn conditional_writes(db: &Client) -> Result<()> {
    assert!(db.cas("v", None, 1, None).await? && !db.cas("v", None, 2, None).await?);
    assert!(db.cas("v", Some(1.into()), 5, Some(MINUTE)).await?);
    let done = db
        .atomic(
            vec![Check::equals("v", 5), Check::exists("h", false).field("f")],
            vec![Operation::incr("v", -1), Operation::hset("h", "f", "x"), Operation::hincr("h", "n", 2), Operation::hdel("h", "f")],
        )
        .await?;
    assert_eq!((done.ok, done.failed_check, done.results.len()), (true, None, 4));
    assert_eq!(done.results[0], 4.into());
    let refused = db.atomic(vec![Check::exists("v", true), Check::equals("v", 5)], vec![Operation::delete("v")]).await?;
    assert_eq!(refused, AtomicResult { ok: false, failed_check: Some(1), results: vec![] });
    assert_eq!(db.get("v").await?, Some(4.into()));

    let limit = RateLimit::new(3, Duration::from_secs(3));
    for remaining in [2, 1, 0] {
        let answer = db.rate_limit("rl", limit.clone()).await?;
        assert_eq!((answer.allowed, answer.remaining, answer.retry_after), (true, remaining, Some(Duration::ZERO)));
    }
    let refused = db.rate_limit("rl", limit).await?;
    assert!(!refused.allowed && refused.retry_after.is_some_and(|wait| !wait.is_zero() && wait <= Duration::from_secs(1)));
    assert_eq!(db.execute("get", vec!["v".into()]).await?, Some(4.into()));
    Ok(())
}

async fn concurrent_use(db: &Client) -> Result<()> {
    let tasks: Vec<_> = (0..16)
        .map(|_| {
            let db = db.clone();
            tokio::spawn(async move {
                for _ in 0..50 {
                    db.incr("n").await?;
                }
                Ok::<_, Error>(())
            })
        })
        .collect();
    for task in tasks {
        task.await.unwrap()?;
    }
    assert_eq!(db.get("n").await?, Some(800.into()));
    Ok(())
}

async fn errors(db: &Client, url: &str) -> Result<()> {
    db.set("text", "abc").await?;
    assert!(matches!(db.incr("text").await, Err(Error::Operation { status: 400, .. })));
    assert!(matches!(db.rename("missing", "x").await, Err(Error::Operation { status: 400, .. })));
    let refused = db.rate_limit("rl", RateLimit::new(0, MINUTE)).await;
    assert!(matches!(refused, Err(Error::Operation { status: 400, .. })), "{refused:?}");
    let refused = Client::connect_with(url, options().api_key("wrong-key")).await.unwrap_err();
    assert!(matches!(refused, Error::Authentication(_)), "{refused:?}");
    let refused = Client::connect_with(url, options().server_id("nobody")).await.unwrap_err();
    assert!(matches!(refused, Error::Authentication(_)), "{refused:?}");
    Ok(())
}

/// Queues, topics, locks, leader election and pub/sub (step 12.9). Part of
/// every_operation: a flush in a test running alongside would delete its queue.
async fn helpers(db: &Client) -> Result<()> {
    // Queue: process() acks results; failures go dead after their attempts.
    let queue = db.queue("rs-jobs");
    queue.delete().await?;
    queue.add(map([("n", 1.into())]), QueueAdd::new()).await?;
    queue.add(map([("n", 2.into()), ("fail", true.into())]), QueueAdd::new().attempts(2)).await?;
    let worker = queue.process(
        |job: Job| async move {
            let Value::Object(data) = job.data else { return Err("not an object".to_string()) };
            if data.contains_key("fail") { Err("boom".into()) } else { Ok(Some(Value::from("done"))) }
        },
        Process { concurrency: 2, block: Duration::from_millis(200), ..Process::default() },
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while queue.counts().await?["dead"] != 1 {
        assert!(std::time::Instant::now() < deadline, "no dead job");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    worker.stop().await;
    assert_eq!(queue.list("completed", 0, 10).await?[0].result, Some("done".into()));
    let dead = &queue.list("dead", 0, 10).await?[0];
    assert_eq!((dead.error.as_deref(), dead.attempts_made), (Some("boom"), 2));
    queue.delete().await?;

    // Topic: a consumer group reads and acks; replay reads from a time.
    let topic = db.topic(&format!("rs-orders-{}", SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap().as_millis()));
    let group = topic.group("billing");
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = seen.clone();
    let consumer = group
        .consume(
            move |entry: StreamEntry| {
                let sink = sink.clone();
                async move {
                    sink.lock().unwrap().push(entry.fields["n"].clone());
                    true
                }
            },
            Duration::from_millis(200),
        )
        .await?;
    assert!(!group.create("$").await?);
    let since = SystemTime::now() - Duration::from_secs(1);
    topic.publish([("n", 1)]).await?;
    topic.publish([("n", 2)]).await?;
    while seen.lock().unwrap().len() < 2 {
        assert!(std::time::Instant::now() < deadline + Duration::from_secs(10), "entries not consumed");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    consumer.stop().await;
    assert_eq!(group.pending().await?, 0);
    assert_eq!(topic.replay(since, None).await?.len(), 2);

    // Locks: with_lock runs one holder at a time, fencing tokens increase.
    let order = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let run = |who: i64| {
        let (db, order) = (db.clone(), order.clone());
        async move {
            db.with_lock("rs-lock", Duration::from_secs(2), Duration::from_secs(5), |lease| async move {
                order.lock().unwrap().push(lease.token);
                tokio::time::sleep(Duration::from_millis(100)).await;
                order.lock().unwrap().push(-who);
            })
            .await
        }
    };
    let (a, b) = tokio::join!(run(1), run(2));
    a?;
    b?;
    let order = order.lock().unwrap().clone();
    assert!(order[1] < 0 && order[2] > order[0], "{order:?}");
    let lock = db.lock("rs-lock", Duration::from_secs(1));
    let lease = lock.acquire(Duration::ZERO).await?.expect("free");
    assert!(lock.is_valid(lease.token).await? && lock.release().await? && !lock.is_valid(lease.token).await?);

    // Leader election: one leader; the other takes over when it steps down.
    let one = db.elect_leader("rs-leader", "one", Duration::from_millis(1500)).await;
    let two = db.elect_leader("rs-leader", "two", Duration::from_millis(1500)).await;
    assert!(one.is_leader() && !two.is_leader());
    one.stop().await?;
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !two.is_leader() {
        assert!(std::time::Instant::now() < deadline, "two never led");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    two.stop().await?;

    // Pub/sub: nobody listens.
    assert_eq!(db.publish("rs.nobody", "hi").await?, 0);
    assert!(db.request("rs.nobody", "ping", Duration::from_millis(200)).await.is_err());
    Ok(())
}
