//! Compare seeded data-catalog workloads with Node 0.5, including the raw LevelDB dump.
//! Usage: cargo run --release -p ssdb-compat --bin differential -- <per-seed> <seeds> [first-seed]
#[path = "../../ssdb-core/tests/common/mod.rs"]
mod common;
use serde_json::{Value as Json, json};
use ssdb_core::{
    core::{Core, CoreOptions},
    js_json,
    value::Value,
};
use ssdb_storage::{Direction, KeyRange, LevelStorage, Storage};
use std::{
    collections::HashSet,
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};
type Check<T> = Result<T, Box<dyn std::error::Error>>;

struct Rng(u64);
impl Rng {
    fn draw(&mut self, n: u64) -> u64 {
        // SplitMix64, independent of platform and library versions.
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        (z ^ (z >> 31)) % n
    }
    fn args(&mut self, op: &str, example: &Json, now: u64) -> Json {
        let i = self.draw(4);
        let key = format!("user:{i}");
        let next = format!("user:{}", (i + 1) % 4);
        let field = ["a", "b", "x:y", "100%"][self.draw(4) as usize];
        let number = self.draw(41) as i64 - 20;
        let ttl = 1 + self.draw(500);
        let value = match self.draw(7) {
            0 => json!(format!("text:{number}")),
            1 => json!(null),
            2 => json!({"$ssdb":"buffer","base64":"AP8="}),
            3 => json!([number, field]),
            4 => json!({"nested":number}),
            _ => json!(number),
        };
        let hash = format!("hash:{}", i % 2);
        let z = format!("z:{}", i % 2);
        let list = format!("list:{}", i % 2);
        let set = format!("set:{}", i % 2);
        let bit = format!("bits:{}", i % 2);
        let pf = format!("count:{}", i % 2);
        let stream = format!("stream:{}", i % 2);
        match op {
            "set" => json!([key,value,{"ttl":ttl,"nx":self.draw(6)==0,"get":self.draw(4)==0}]),
            "setnx" | "getset" => json!([key, value]),
            "get" | "del" | "unlink" | "type" | "exists" | "ttl" | "pttl" | "persist"
            | "strlen" | "incr" | "decr" => json!([key]),
            "append" => json!([key, field]),
            "expire" | "pexpire" => json!([key, ttl]),
            "expireat" => json!([key, now + ttl]),
            "incrby" | "decrby" => json!([key, number]),
            "rename" | "renamenx" => json!([key, next]),
            "keys" => json!([if i == 0 { "*" } else { "user:*" }]),
            "scan" => json!([{"prefix":"user:","limit":1+i}]),
            "scanKeys" => json!([{"match":"user:*","count":1+i}]),
            "getAllKeysPage" => json!([{"limit":1+i}]),
            "mset" | "msetnx" => json!([[[key, value], [next, number]]]),
            "mget" | "mdelete" => json!([[key, next]]),
            "batch" => {
                json!([[{"type":"set","key":key,"value":value},{"type":"delete","key":next}]])
            }
            "hset" => json!([hash, field, value]),
            "hmset" => json!([hash,{(field):value,"total":number}]),
            "hmget" => json!([hash, [field, "total"]]),
            "hincrby" => json!([hash, "total", number]),
            "hget" | "hdel" | "hexists" => json!([hash, field]),
            "hkeys" | "hvals" | "hgetall" | "hlen" => json!([hash]),
            "zset" | "zincrby" => json!([z, field, number]),
            "zscore" | "zget" | "zrank" | "zrevrank" | "zdel" | "zrem" => json!([z, field]),
            "zcard" => json!([z]),
            "zrange" | "zrevrange" => json!([z,0,-1,{"withScores":i%2==0}]),
            "zrangebyscore" | "zcount" | "zremrangebyscore" => json!([z, "-inf", number]),
            "zrevrangebyscore" => json!([z, "+inf", number]),
            "atomic" => {
                json!([{"checks":[],"operations":[{"type":"incr","key":"stock","by":number},{"type":"set","key":key,"value":value}]}])
            }
            "cas" => json!([key,{"$ssdb":"undefined"},value]),
            "rateLimit" => json!([key,{"limit":7,"period":1000,"cost":self.draw(9)}]),
            "lpush" | "rpush" => json!([list, [value, field]]),
            "lpop" | "rpop" | "llen" => json!([list]),
            "lindex" => json!([list, number % 3]),
            "lrange" => json!([list, 0, -1]),
            "sadd" | "srem" => json!([set, [field, number]]),
            "scard" | "smembers" => json!([set]),
            "sismember" => json!([set, field]),
            "setbit" => json!([bit, self.draw(128), self.draw(2)]),
            "getbit" => json!([bit, self.draw(128)]),
            "bitcount" => json!([bit]),
            "bitop" => json!(["OR", "bits:out", ["bits:0", "bits:1"]]),
            "bitfield" => json!([bit,[{"operation":"GET","offset":self.draw(128)}]]),
            "pfadd" => json!([pf, [number, field]]),
            "pfcount" => json!([[pf]]),
            "pfmerge" => json!(["count:out", ["count:0", "count:1"]]),
            "geoadd" => json!(["places",[{"longitude":number,"latitude":i,"member":field}]]),
            "geodist" => json!(["places", field, "a", "km"]),
            "geosearch" => json!(["places", 0, 0, 5000, "km"]),
            "xadd" => json!([stream,{"type":field,"n":number}]),
            "xrange" => json!([stream, "-", "+", 10]),
            "xread" => json!([{(stream):"0-0"},10]),
            "jsonset" => json!(["document",{"active":i%2==1,"n":number}]),
            "jsonget" => json!(["document", if i == 0 { "$" } else { "$.active" }]),
            _ => example.clone(),
        }
    }
}

fn normalize_stats(value: &mut Json) -> Check<()> {
    // Timings depend on the machine. Validate the shape and ordering of each
    // distribution and retain all counts, errors, rates, bytes and other fields.
    let stats = &mut value["ok"];
    let normalize = |summary: &mut Json| -> Check<()> {
        let mut prev = 0.;
        for k in ["p50Ms", "p95Ms", "p99Ms", "maxMs"] {
            let x = summary[k].as_f64().ok_or("missing latency percentile")?;
            if x < prev {
                return Err("non-monotonic latency".into());
            }
            prev = x;
            summary[k] = json!(0);
        }
        if !summary["meanMs"]
            .as_f64()
            .is_some_and(|n| n >= 0. && n <= prev)
        {
            return Err("invalid mean".into());
        }
        summary["meanMs"] = json!(0);
        Ok(())
    };
    for k in ["readLatency", "writeLatency"] {
        normalize(&mut stats[k])?;
    }
    for s in stats["operations"]
        .as_object_mut()
        .ok_or("missing operations")?
        .values_mut()
    {
        normalize(s)?;
    }
    Ok(())
}
fn difference(a: &Json, b: &Json) -> String {
    if let (Some(x), Some(y)) = (a.as_object(), b.as_object()) {
        return x
            .keys()
            .chain(y.keys())
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .filter(|k| x.get(*k) != y.get(*k))
            .map(|k| format!("{k}: {}", difference(&a[k], &b[k])))
            .take(6)
            .collect::<Vec<_>>()
            .join(", ");
    }
    if let (Some(x), Some(y)) = (a.as_array(), b.as_array()) {
        let i = x
            .iter()
            .zip(y)
            .position(|(a, b)| a != b)
            .unwrap_or(x.len().min(y.len()));
        return format!(
            "index {i} ({} vs {} rows) {}",
            x.len(),
            y.len(),
            difference(&a[i], &b[i])
        );
    }
    format!("Rust={a} Node={b}").chars().take(320).collect()
}

async fn run(seed: u64, count: usize) -> Check<()> {
    let dir = tempfile::tempdir()?;
    let clock = Arc::new(AtomicU64::new(1700000000000));
    let source = clock.clone();
    let db = Core::open(
        LevelStorage::open(dir.path(), &Default::default())?,
        CoreOptions {
            clock: Arc::new(move || source.load(Ordering::Relaxed)),
            ..Default::default()
        },
    )
    .await?;
    let mut node =
        Command::new(std::env::var_os("SSDB_TEST_NODE20").unwrap_or_else(|| "node".into()))
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("node-driver.cjs"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
    let mut input = BufWriter::new(node.stdin.take().unwrap());
    let reader = BufReader::new(node.stdout.take().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    let drain = std::thread::spawn(move || {
        for line in reader.lines() {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    writeln!(input, "{}", json!({"op":"$catalog"}))?;
    input.flush()?;
    let catalog: Json = serde_json::from_str(&rx.recv()??)?;
    let ops = catalog["ok"].as_array().ok_or("invalid catalog")?;
    if count < ops.len() {
        return Err("too few operations for coverage".into());
    }
    let mut rng = Rng(seed);
    let mut order: Vec<_> = (0..ops.len()).collect();
    for i in (1..order.len()).rev() {
        order.swap(i, rng.draw(i as u64 + 1) as usize);
    }
    let mut covered = HashSet::new();
    let mut now = clock.load(Ordering::Relaxed);
    let mut failures = 0;
    for base in (0..count).step_by(128) {
        let mut batch = vec![];
        for index in base..(base + 128).min(count) {
            let id = if let Some(&scheduled) = order.get(index) {
                scheduled
            } else {
                loop {
                    let i = rng.draw(ops.len() as u64) as usize;
                    if !matches!(ops[i][0].as_str(), Some("flush" | "flushall" | "stats"))
                        || rng.draw(6) == 0
                    {
                        break i;
                    }
                }
            };
            let op = ops[id][0].as_str().unwrap();
            covered.insert(op);
            now += rng.draw(6);
            let args = rng.args(op, &ops[id][1], now);
            let sample = rng.draw(65536) as f64 / 65536.;
            let mut request = json!({"op":op,"args":args,"now":now});
            if op == "randomkey" {
                request["random"] = json!(sample);
            }
            writeln!(input, "{request}")?;
            batch.push((index, op, args, now, sample));
        }
        input.flush()?;
        for (index, op, args, at, sample) in batch {
            clock.store(at, Ordering::Relaxed);
            let parsed = js_json::parse(&args.to_string())?;
            let result = if op == "randomkey" {
                db.randomkey_with(sample)
                    .await
                    .map(|v| v.map_or(Value::Undefined, Value::String))
            } else {
                common::call(&db, op, common::arr(Some(&parsed)), 500).await
            };
            let rust = match result {
                Ok(v) => format!("{{\"ok\":{}}}", js_json::stringify(&v.to_wire())),
                Err(e) => json!({"error":format!("{}: {}",e.name(),e.message())}).to_string(),
            };
            let reference = rx.recv()??;
            if rust != reference {
                let mut a: Json = serde_json::from_str(&rust)?;
                let mut b: Json = serde_json::from_str(&reference)?;
                if op == "stats" {
                    normalize_stats(&mut a)?;
                    normalize_stats(&mut b)?;
                    if a == b {
                        continue;
                    }
                }
                failures += 1;
                if failures <= 8 {
                    eprintln!(
                        "seed={seed} step={index} {op} {args} {}",
                        if a == b {
                            format!("wire: {rust} != {reference}")
                        } else {
                            difference(&a, &b)
                        }
                    );
                }
            }
        }
    }
    writeln!(input, "{}", json!({"op":"$dump"}))?;
    input.flush()?;
    drop(input);
    let dump: Json = serde_json::from_str(&rx.recv()??)?;
    let hex = |v: &[u8]| v.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let rows = db
        .storage()
        .inner()
        .iter(&KeyRange::all(), Direction::Forward, None, None)?;
    let actual = json!(
        rows.iter()
            .map(|(k, v)| format!("{}\t{}", hex(k), hex(v)))
            .collect::<Vec<_>>()
    );
    if actual != dump["ok"] {
        failures += 1;
        eprintln!("seed={seed} dump {}", difference(&actual, &dump["ok"]));
    }
    let status = node.wait()?;
    drain.join().unwrap();
    if !status.success() || rx.try_recv().is_ok() {
        return Err("unexpected Node termination or output".into());
    }
    println!(
        "seed {seed}: {count} operations, {}/{} catalog entries, {} raw rows, {failures} differences",
        covered.len(),
        ops.len(),
        rows.len()
    );
    if covered.len() != ops.len() || failures != 0 {
        return Err("differential failed".into());
    }
    Ok(())
}
#[tokio::main(flavor = "current_thread")]
async fn main() -> Check<()> {
    let args = std::env::args().collect::<Vec<_>>();
    let number = |i: usize, default: u64| args.get(i).map_or(Ok(default), |s| s.parse::<u64>());
    let count = number(1, 10000)?;
    let seeds = number(2, 1)?;
    let first = number(3, 1)?;
    if seeds == 0 {
        return Err("expected at least one seed".into());
    }
    for i in 0..seeds {
        run(first.wrapping_add(i), count.try_into()?).await?;
    }
    Ok(())
}
