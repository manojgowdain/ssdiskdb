//! SSDiskDB e2e for the Rust client: the feature list of test/shared/suite.mjs,
//! then isolation and authentication. SSDISKDB_URL selects the transport.
use serde::{Deserialize, Serialize};
use ssdiskdb::*;
use std::{env, fmt::Debug, process::exit, time::Duration};

type Outcome = std::result::Result<(), String>;
const P: &str = "e2e:rust:";
const MINUTE: Duration = Duration::from_secs(60);

fn k(name: &str) -> String {
    format!("{P}{name}")
}

fn eq<T: PartialEq<U> + Debug, U: Debug>(label: &str, got: T, want: U) -> Outcome {
    if got == want { Ok(()) } else { Err(format!("{label}: expected {want:?}, got {got:?}")) }
}

/// `?` on a client error inside a check.
trait Say<T> {
    fn say(self) -> std::result::Result<T, String>;
}
impl<T> Say<T> for Result<T> {
    fn say(self) -> std::result::Result<T, String> {
        self.map_err(|error| error.to_string())
    }
}

async fn strings_ttl(db: &Client) -> Outcome {
    #[derive(Serialize, Deserialize, PartialEq, Debug)]
    struct User {
        name: String,
    }
    db.set_json(&k("user:1"), &User { name: "Asha".into() }).await.say()?;
    eq("get_as", db.get_as(&k("user:1")).await.say()?, Some(User { name: "Asha".into() }))?;
    eq("expire", db.expire(&k("user:1"), MINUTE).await.say()?, true)?;
    let left = db.ttl(&k("user:1")).await.say()?;
    eq("ttl ~1m", matches!(left, Some(Ttl::After(left)) if left > Duration::from_secs(50) && left <= MINUTE), true)?;
    eq("persist", db.persist(&k("user:1")).await.say()?, true)?;
    eq("ttl after persist", db.ttl(&k("user:1")).await.say()?, Some(Ttl::Never))?;
    eq("missing", db.get(&k("missing")).await.say()?, None)?;
    eq("ttl missing", db.ttl(&k("missing")).await.say()?, None)?;
    db.set(&k("bin"), b"\x00\x01\xff").await.say()?;
    eq("bytes", db.get(&k("bin")).await.say()?, Some(b"\x00\x01\xff".into()))?;
    db.set_with(&k("short"), "v", SetOptions::new().ttl(Duration::from_millis(1200))).await.say()?;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    eq("expired", db.exists(&k("short")).await.say()?, false)?;
    db.mset([(k("m1"), Value::from(1)), (k("m2"), "two".into())], None).await.say()?;
    let values = db.mget(&[&k("m1"), &k("m2"), &k("mx")]).await.say()?;
    eq("mget", values, vec![Some(1.into()), Some("two".into()), None])?;
    eq("type", db.key_type(&k("m1")).await.say()?, "string")?;
    eq("del", (db.del(&k("m1")).await.say()?, db.del(&k("m1")).await.say()?), (true, false))
}

async fn counters(db: &Client) -> Outcome {
    eq("incr", (db.incr(&k("views")).await.say()?, db.incrby(&k("views"), 4).await.say()?), (1, 5))
}

async fn hashes(db: &Client) -> Outcome {
    db.hset(&k("profile"), "role", "admin", None).await.say()?;
    db.hmset(&k("profile"), [("age", 30)], None).await.say()?;
    let hash = db.hgetall(&k("profile")).await.say()?;
    eq("hgetall", hash.into_iter().collect::<Vec<_>>(), vec![("age".to_string(), Value::Int(30)), ("role".into(), "admin".into())])
}

async fn lists(db: &Client) -> Outcome {
    eq("rpush", db.rpush(&k("q"), ["a", "b"]).await.say()?, 2)?;
    eq("lpop", db.lpop(&k("q")).await.say()?, Some("a".into()))?;
    eq("lrange", db.lrange(&k("q"), 0, -1).await.say()?, vec![Value::from("b")])
}

async fn sets(db: &Client) -> Outcome {
    eq("sadd", db.sadd(&k("s"), ["x", "y", "x"]).await.say()?, 2)?;
    let mut members: Vec<_> = db.smembers(&k("s")).await.say()?.into_iter().map(|m| format!("{m:?}")).collect();
    members.sort();
    eq("smembers", members, vec![r#"String("x")"#, r#"String("y")"#])
}

async fn sorted_sets(db: &Client) -> Outcome {
    db.zset(&k("scores"), "asha", 10.0, None).await.say()?;
    db.zset(&k("scores"), "lin", 20.0, None).await.say()?;
    let top = db.zrevrange_with_scores(&k("scores"), 0, 9).await.say()?;
    eq("zrevrange", top, vec![("lin".to_string(), 20.0), ("asha".into(), 10.0)])?;
    eq("zrangebyscore", db.zrangebyscore(&k("scores"), ScoreRange::new("(10", "+inf")).await.say()?, vec!["lin"])
}

async fn json(db: &Client) -> Outcome {
    db.jsonset(&k("doc"), "$.user.name", "Asha").await.say()?;
    eq("jsonget", db.jsonget(&k("doc"), "$.user.name").await.say()?, Some("Asha".into()))?;
    eq("missing path", db.jsonget(&k("doc"), "$.user.nope").await.say()?, None)
}

async fn streams(db: &Client) -> Outcome {
    let first = db.xadd(&k("x"), [("e", "a")]).await.say()?;
    let second = db.xadd(&k("x"), [("e", "b")]).await.say()?;
    eq("xrange", db.xrange(&k("x"), "-", "+", None).await.say()?.len(), 2)?;
    let read = db.xread(&[(&k("x"), &first)], None).await.say()?;
    eq("xread", read[&k("x")].iter().map(|entry| entry.id.clone()).collect::<Vec<_>>(), vec![second])
}

async fn geo(db: &Client) -> Outcome {
    let places = [GeoMember::new(77.5946, 12.9716, "blr"), GeoMember::new(78.4867, 17.385, "hyd")];
    eq("geoadd", db.geoadd(&k("g"), &places).await.say()?, 2)?;
    let distance = db.geodist(&k("g"), "blr", "hyd", GeoUnit::Kilometers).await.say()?.unwrap_or_default();
    eq("geodist", distance > 480.0 && distance < 520.0, true)?;
    eq("geosearch", db.geosearch(&k("g"), 77.6, 12.97, 50.0, GeoUnit::Kilometers).await.say()?, vec!["blr"])
}

async fn bits(db: &Client) -> Outcome {
    db.setbit(&k("bits"), 7, true).await.say()?;
    db.setbit(&k("bits"), 9, true).await.say()?;
    eq("bitcount", db.bitcount(&k("bits")).await.say()?, 2)?;
    db.pfadd(&k("pf"), [1, 2, 2]).await.say()?;
    eq("pfcount", db.pfcount(&[&k("pf")]).await.say()?, 2)
}

async fn atomic_cas(db: &Client) -> Outcome {
    let (stock, order, version) = (k("stock"), k("order:1"), k("version"));
    db.set(&stock, 5).await.say()?;
    let check = || vec![Check::equals(&stock, 5)];
    let done = db.atomic(check(), vec![Operation::incr(&stock, -1), Operation::set(&order, "reserved")]).await.say()?;
    eq("atomic", done.ok, true)?;
    let refused = db.atomic(check(), vec![Operation::set(&order, "NO")]).await.say()?;
    eq("atomic refused", (refused.ok, refused.failed_check), (false, Some(0)))?;
    eq("order", db.get(&order).await.say()?, Some("reserved".into()))?;
    eq("cas missing", db.cas(&version, None, 1, None).await.say()?, true)?;
    eq("cas 1->2", db.cas(&version, Some(1.into()), 2, None).await.say()?, true)?;
    eq("cas stale", db.cas(&version, Some(1.into()), 3, None).await.say()?, false)
}

async fn rate_limit(db: &Client) -> Outcome {
    let mut answers = Vec::new();
    for _ in 0..4 {
        answers.push(db.rate_limit(&k("rl"), RateLimit::new(3, MINUTE)).await.say()?);
    }
    let seen: Vec<_> = answers.iter().map(|answer| (answer.allowed, answer.remaining)).collect();
    eq("answers", seen, vec![(true, 2), (true, 1), (true, 0), (false, 0)])?;
    let wait = answers[3].retry_after.unwrap_or_default();
    eq("retry_after", !wait.is_zero() && wait <= Duration::from_secs(20), true)?;
    eq("limit 0 refused", db.rate_limit(&k("rl"), RateLimit::new(0, MINUTE)).await.is_err(), true)
}

async fn scan(db: &Client) -> Outcome {
    for i in 0..25 {
        db.set(&k(&format!("scan:{i:02}")), i).await.say()?;
    }
    let mut keys = db.scan_iter(ScanKeysOptions::new().matching(&k("scan:*")).count(10));
    let mut found = 0;
    while keys.next().await.say()?.is_some() {
        found += 1;
    }
    eq("scan", found, 25)
}

async fn concurrent(db: &Client) -> Outcome {
    let tasks: Vec<_> = (0..20)
        .map(|_| {
            let db = db.clone();
            tokio::spawn(async move {
                for _ in 0..20 {
                    db.incr(&k("n")).await?;
                }
                Ok::<_, Error>(())
            })
        })
        .collect();
    for task in tasks {
        task.await.map_err(|error| error.to_string())?.say()?;
    }
    eq("total", db.get(&k("n")).await.say()?, Some(400.into()))
}

async fn errors(db: &Client) -> Outcome {
    db.set(&k("str"), "abc").await.say()?;
    let refused = db.incr(&k("str")).await;
    eq("incr of text", matches!(refused, Err(Error::Operation { status: 400, .. })), true)?;
    eq("big integer", matches!(db.set(&k("big"), 1_i64 << 60).await, Err(Error::Value(_))), true)?;
    let refused = Client::connect("ssdiskdb+encry://k@127.0.0.1:8971/x").await;
    eq("encryption URL", matches!(refused, Err(Error::Config(_))), true)?;
    let refused = Client::connect("ssdiskdb://k@127.0.0.1:1/x").await;
    eq("unreachable", matches!(refused, Err(Error::Connection { .. })), true)
}

async fn authentication(url: &str) -> Outcome {
    let wrong_key = Client::connect_with(url, Options::new().api_key("wrong")).await;
    eq("wrong key", matches!(wrong_key, Err(Error::Authentication(_))), true)?;
    let wrong_id = Client::connect_with(url, Options::new().server_id("nobody")).await;
    eq("wrong server ID", matches!(wrong_id, Err(Error::Authentication(_))), true)
}

async fn isolation(db: &Client, other: &str) -> Outcome {
    let other = Client::connect(other).await.say()?;
    db.set(&k("mine"), "secret").await.say()?;
    eq("get", other.get(&k("mine")).await.say()?, None)?;
    eq("keys", other.keys(&k("*")).await.say()?, Vec::<String>::new())?;
    eq("del", other.del(&k("mine")).await.say()?, false)?;
    eq("still there", db.get(&k("mine")).await.say()?, Some("secret".into()))
}

async fn cleanup(db: &Client) -> Outcome {
    for key in db.keys(&k("*")).await.say()? {
        db.del(&key).await.say()?;
    }
    eq("left", db.keys(&k("*")).await.say()?.len(), 0)
}

#[tokio::main]
async fn main() {
    let url = env::var("SSDISKDB_URL").expect("SSDISKDB_URL is not set; run conformance/run.mjs");
    let db = Client::connect(&url).await.unwrap_or_else(|error| {
        println!("FAIL  connect: {error}");
        exit(1)
    });
    let (mut passed, mut failed) = (0, 0);
    macro_rules! check {
        ($($name:ident($($arg:expr),*);)*) => {$(
            match $name($($arg),*).await {
                Ok(()) => { passed += 1; println!("PASS  {}", stringify!($name)); }
                Err(why) => { failed += 1; println!("FAIL  {}  -- {why}", stringify!($name)); }
            }
        )*};
    }
    check! {
        cleanup(&db); strings_ttl(&db); counters(&db); hashes(&db); lists(&db); sets(&db); sorted_sets(&db); json(&db);
        streams(&db); geo(&db); bits(&db); atomic_cas(&db); rate_limit(&db); scan(&db); concurrent(&db); errors(&db);
        authentication(&url);
    }
    match env::var("SSDISKDB_OTHER_URL") {
        Ok(other) if !other.is_empty() => check! { isolation(&db, &other); },
        _ => eprintln!("SSDISKDB_OTHER_URL not set, isolation check skipped"),
    }
    check! { cleanup(&db); }
    println!("\nrust: {passed}/{} passed", passed + failed);
    exit(i32::from(failed > 0));
}
