// One example for every operation, in every way to call it. The API reference
// generator (generate-api-reference.mjs) runs them all against a real server
// and writes down the answers it gets.
//
//   setup   operations that run first, on an empty namespace
//   args    the arguments of the example call
//   redis   the Redis command that does the same, as an argument list
//   note    shown under the example
//   show    replaces an answer that differs from run to run

const user = ["set", "user:1", { name: "Asha" }];
const views = ["set", "views", 10];
const profile = ["hmset", "profile:1", { name: "Asha", city: "Mysuru" }];
const scores = [["zset", "scores", "asha", 10], ["zset", "scores", "ravi", 25], ["zset", "scores", "mei", 40]];
const jobs = ["rpush", "jobs", ["resize", "email", "report"]];
const tags = ["sadd", "tags", ["fast"]];
const places = ["geoadd", "places", [{ longitude: 77.5946, latitude: 12.9716, member: "Bengaluru" }, { longitude: 76.6394, latitude: 12.2958, member: "Mysuru" }]];
const events = [["xadd", "events", { type: "login" }, "1-0"], ["xadd", "events", { type: "order" }, "2-0"]];
const doc = ["jsonset", "cart:1", { items: 2, user: { name: "Asha" } }];
const expiring = ["set", "session:1", "open", { ttl: 60_000 }];

export const EXAMPLES = {
  // Strings
  get: { setup: [user], args: ["user:1"], redis: ["GET", "user:1"], python: `db.get("user:1")`, go: `user, err := db.Get(ctx, "user:1")`, note: "A Redis client receives objects and numbers as their JSON text." },
  set: { args: ["user:1", { name: "Asha" }, { ttl: 60_000 }], redis: ["SET", "user:1", '{"name":"Asha"}', "PX", "60000"], python: `db.set("user:1", {"name": "Asha"}, ttl_ms=60_000)`, go: `stored, err := db.Set(ctx, "user:1", map[string]any{"name": "Asha"}, ssdiskdb.TTL(time.Minute))`, note: "A Redis client stores text. The native clients store JSON types and bytes, so `get` answers an object again." },
  setnx: { args: ["lock:1", "worker-a", { ttl: 30_000 }], redis: ["SET", "lock:1", "worker-a", "NX", "PX", "30000"], python: `db.setnx("lock:1", "worker-a", ttl_ms=30_000)`, go: `stored, err := db.SetNX(ctx, "lock:1", "worker-a", ssdiskdb.TTL(30*time.Second))` },
  getset: { setup: [["set", "status", "open"]], args: ["status", "closed"], redis: ["SET", "status", "closed", "GET"], python: `db.getset("status", "closed")`, go: `previous, existed, err := db.GetSet(ctx, "status", "closed")` },
  append: { setup: [["set", "log", "started"]], args: ["log", ", stopped"], redis: ["APPEND", "log", ", stopped"], python: `db.append("log", ", stopped")`, go: `length, err := db.Append(ctx, "log", ", stopped")` },
  strlen: { setup: [["set", "log", "started"]], args: ["log"], redis: ["STRLEN", "log"], python: `db.strlen("log")`, go: `length, err := db.StrLen(ctx, "log")` },
  mget: { setup: [["mset", [["a", 1], ["b", 2]]]], args: [["a", "b", "missing"]], redis: ["MGET", "a", "b", "missing"], python: `db.mget(["a", "b", "missing"])`, go: `values, err := db.MGet(ctx, "a", "b", "missing")` },
  mset: { args: [[["a", 1], { key: "b", value: 2, ttl: 60_000 }]], redis: ["MSET", "a", "1", "b", "2"], python: `db.mset({"a": 1, "b": 2})`, go: `written, err := db.MSet(ctx, map[string]any{"a": 1, "b": 2})`, note: "Give an entry its own expiry with the object form. Redis's `MSET` has no expiry." },
  msetnx: { args: [[["a", 1], ["b", 2]]], redis: ["MSETNX", "a", "1", "b", "2"], python: `db.msetnx({"a": 1, "b": 2})`, go: `stored, err := db.MSetNX(ctx, map[string]any{"a": 1, "b": 2})` },
  mdelete: { setup: [["mset", [["a", 1], ["b", 2]]]], args: [["a", "b"]], redis: ["DEL", "a", "b"], python: `db.mdelete(["a", "b"])`, go: `count, err := db.MDelete(ctx, "a", "b")`, note: "This deletes string keys only, in one step. Redis's `DEL` deletes keys of every type." },
  batch: { setup: [["set", "draft", 1]], args: [[{ type: "set", key: "final", value: 1 }, { type: "delete", key: "draft" }]], redisNote: "Redis clients use `MULTI` and `EXEC`.", python: `db.batch([{"type": "set", "key": "final", "value": 1}, {"type": "delete", "key": "draft"}])`, go: `changed, err := db.Batch(ctx, ssdiskdb.SetOp("final", 1), ssdiskdb.DeleteOp("draft"))` },
  scan: { setup: [["mset", [["user:1", "Asha"], ["user:2", "Ravi"]]]], args: [{ prefix: "user:", limit: 100 }], redisNote: "Redis clients use `SCAN` for the names, then `MGET`.", python: `db.scan(prefix="user:", limit=100)`, go: `page, err := db.Scan(ctx, ssdiskdb.ScanOptions{Prefix: "user:", Limit: 100})` },

  // Counters
  incr: { setup: [views], args: ["views"], redis: ["INCR", "views"], python: `db.incr("views")`, go: `views, err := db.Incr(ctx, "views")` },
  decr: { setup: [views], args: ["views"], redis: ["DECR", "views"], python: `db.decr("views")`, go: `views, err := db.Decr(ctx, "views")` },
  incrby: { setup: [views], args: ["views", 5], redis: ["INCRBY", "views", "5"], python: `db.incrby("views", 5)`, go: `views, err := db.IncrBy(ctx, "views", 5)` },
  decrby: { setup: [views], args: ["views", 5], redis: ["DECRBY", "views", "5"], python: `db.decrby("views", 5)`, go: `views, err := db.DecrBy(ctx, "views", 5)` },

  // Keys and expiry
  del: { setup: [user], args: ["user:1"], redis: ["DEL", "user:1"], python: `db.delete("user:1")`, go: `deleted, err := db.Del(ctx, "user:1")` },
  unlink: { setup: [user], args: ["user:1"], redis: ["UNLINK", "user:1"], python: `db.unlink("user:1")`, go: `deleted, err := db.Unlink(ctx, "user:1")` },
  exists: { setup: [user], args: ["user:1"], redis: ["EXISTS", "user:1"], python: `db.exists("user:1")`, go: `exists, err := db.Exists(ctx, "user:1")` },
  type: { setup: [profile], args: ["profile:1"], redis: ["TYPE", "profile:1"], python: `db.type("profile:1")`, go: `kind, err := db.Type(ctx, "profile:1")` },
  expire: { setup: [user], args: ["user:1", 60_000], redis: ["PEXPIRE", "user:1", "60000"], python: `db.expire("user:1", 60_000)`, go: `ok, err := db.Expire(ctx, "user:1", time.Minute)`, note: "Durations are milliseconds here. Redis's `EXPIRE` takes seconds, and over the Redis protocol SSDiskDB does too." },
  pexpire: { setup: [user], args: ["user:1", 60_000], redis: ["PEXPIRE", "user:1", "60000"], python: `db.pexpire("user:1", 60_000)`, go: `ok, err := db.PExpire(ctx, "user:1", time.Minute)` },
  expireat: { setup: [user], args: ["user:1", 4_102_444_800_000], redis: ["PEXPIREAT", "user:1", "4102444800000"], python: `db.expireat("user:1", 4_102_444_800_000)`, go: `ok, err := db.ExpireAt(ctx, "user:1", time.UnixMilli(4102444800000))` },
  ttl: { setup: [expiring], args: ["session:1"], show: 59_998, redis: ["PTTL", "session:1"], python: `db.ttl("session:1")`, go: `left, err := db.TTL(ctx, "session:1")`, note: "Redis's `TTL` answers in seconds; `PTTL` is the one in milliseconds." },
  pttl: { setup: [expiring], args: ["session:1"], show: 59_998, redis: ["PTTL", "session:1"], python: `db.pttl("session:1")`, go: `left, err := db.PTTL(ctx, "session:1")` },
  persist: { setup: [expiring], args: ["session:1"], redis: ["PERSIST", "session:1"], python: `db.persist("session:1")`, go: `removed, err := db.Persist(ctx, "session:1")` },
  rename: { setup: [user], args: ["user:1", "user:2"], redis: ["RENAME", "user:1", "user:2"], python: `db.rename("user:1", "user:2")`, go: `err := db.Rename(ctx, "user:1", "user:2")` },
  renamenx: { setup: [user], args: ["user:1", "user:2"], redis: ["RENAMENX", "user:1", "user:2"], python: `db.renamenx("user:1", "user:2")`, go: `renamed, err := db.RenameNX(ctx, "user:1", "user:2")` },
  keys: { setup: [user, profile], args: ["user:*"], redis: ["KEYS", "user:*"], python: `db.keys("user:*")`, go: `names, err := db.Keys(ctx, "user:*")` },
  scanKeys: { setup: [user, profile], args: [{ match: "user:*", count: 100 }], redis: ["SCAN", "0", "MATCH", "user:*", "COUNT", "100"], python: `db.scan_keys(match="user:*", count=100)`, go: `page, err := db.ScanKeys(ctx, ssdiskdb.ScanKeysOptions{Match: "user:*", Count: 100})`, note: "Python's `scan_iter` and Go's `ScanIter` follow the cursor for you." },
  randomkey: { setup: [user], args: [], redis: ["RANDOMKEY"], python: `db.randomkey()`, go: `name, err := db.RandomKey(ctx)` },
  dbsize: { setup: [user, profile], args: [], redis: ["DBSIZE"], python: `db.dbsize()`, go: `count, err := db.DBSize(ctx)` },
  getAllKeys: { setup: [profile], args: [], redisNote: "There is no such command. Use `SCAN`.", python: `db.get_all_keys()`, go: `entries, err := db.GetAllKeys(ctx)` },
  getAllKeysPage: { setup: [user, profile], args: [{ limit: 2 }], redisNote: "There is no such command. Use `SCAN`.", python: `db.get_all_keys_page(limit=2)`, go: `page, err := db.GetAllKeysPage(ctx, ssdiskdb.KeyPageOptions{Limit: 2})`, note: "Type names in this operation are `exact-set` and `geospatial`, where `type` and `scanKeys` say `pf` and `geo`." },

  // Hashes
  hset: { args: ["profile:1", "name", "Asha"], redis: ["HSET", "profile:1", "name", "Asha"], python: `db.hset("profile:1", "name", "Asha")`, go: `err := db.HSet(ctx, "profile:1", "name", "Asha")`, note: "`hset` answers 1 for an existing field too. Over the Redis protocol, `HSET` counts new fields only, as Redis does." },
  hmset: { args: ["profile:1", { name: "Asha", city: "Mysuru" }], redis: ["HSET", "profile:1", "name", "Asha", "city", "Mysuru"], python: `db.hmset("profile:1", {"name": "Asha", "city": "Mysuru"})`, go: `written, err := db.HMSet(ctx, "profile:1", map[string]any{"name": "Asha", "city": "Mysuru"})` },
  hget: { setup: [profile], args: ["profile:1", "name"], redis: ["HGET", "profile:1", "name"], python: `db.hget("profile:1", "name")`, go: `name, err := db.HGet(ctx, "profile:1", "name")` },
  hmget: { setup: [profile], args: ["profile:1", ["name", "phone"]], redis: ["HMGET", "profile:1", "name", "phone"], python: `db.hmget("profile:1", ["name", "phone"])`, go: `values, err := db.HMGet(ctx, "profile:1", "name", "phone")` },
  hgetall: { setup: [profile], args: ["profile:1"], redis: ["HGETALL", "profile:1"], python: `db.hgetall("profile:1")`, go: `profile, err := db.HGetAll(ctx, "profile:1")` },
  hdel: { setup: [profile], args: ["profile:1", "city"], redis: ["HDEL", "profile:1", "city"], python: `db.hdel("profile:1", "city")`, go: `deleted, err := db.HDel(ctx, "profile:1", "city")` },
  hexists: { setup: [profile], args: ["profile:1", "city"], redis: ["HEXISTS", "profile:1", "city"], python: `db.hexists("profile:1", "city")`, go: `exists, err := db.HExists(ctx, "profile:1", "city")` },
  hlen: { setup: [profile], args: ["profile:1"], redis: ["HLEN", "profile:1"], python: `db.hlen("profile:1")`, go: `count, err := db.HLen(ctx, "profile:1")` },
  hkeys: { setup: [profile], args: ["profile:1"], redis: ["HKEYS", "profile:1"], python: `db.hkeys("profile:1")`, go: `fields, err := db.HKeys(ctx, "profile:1")` },
  hvals: { setup: [profile], args: ["profile:1"], redis: ["HVALS", "profile:1"], python: `db.hvals("profile:1")`, go: `values, err := db.HVals(ctx, "profile:1")` },
  hincrby: { setup: [["hset", "stats", "views", 10]], args: ["stats", "views", 5], redis: ["HINCRBY", "stats", "views", "5"], python: `db.hincrby("stats", "views", 5)`, go: `views, err := db.HIncrBy(ctx, "stats", "views", 5)` },

  // Lists
  lpush: { setup: [jobs], args: ["jobs", ["urgent"]], redis: ["LPUSH", "jobs", "urgent"], python: `db.lpush("jobs", "urgent")`, go: `length, err := db.LPush(ctx, "jobs", "urgent")` },
  rpush: { args: ["jobs", ["resize", "email"]], redis: ["RPUSH", "jobs", "resize", "email"], python: `db.rpush("jobs", "resize", "email")`, go: `length, err := db.RPush(ctx, "jobs", "resize", "email")` },
  lpop: { setup: [jobs], args: ["jobs"], redis: ["LPOP", "jobs"], python: `db.lpop("jobs")`, go: `job, err := db.LPop(ctx, "jobs")`, note: "To wait for an item instead of asking again and again, use `BLPOP` over the Redis protocol." },
  rpop: { setup: [jobs], args: ["jobs"], redis: ["RPOP", "jobs"], python: `db.rpop("jobs")`, go: `job, err := db.RPop(ctx, "jobs")` },
  lrange: { setup: [jobs], args: ["jobs", 0, -1], redis: ["LRANGE", "jobs", "0", "-1"], python: `db.lrange("jobs", 0, -1)`, go: `jobs, err := db.LRange(ctx, "jobs", 0, -1)` },
  llen: { setup: [jobs], args: ["jobs"], redis: ["LLEN", "jobs"], python: `db.llen("jobs")`, go: `length, err := db.LLen(ctx, "jobs")` },
  lindex: { setup: [jobs], args: ["jobs", 1], redis: ["LINDEX", "jobs", "1"], python: `db.lindex("jobs", 1)`, go: `job, err := db.LIndex(ctx, "jobs", 1)` },

  // Sets
  sadd: { setup: [tags], args: ["tags", ["fast", "disk"]], redis: ["SADD", "tags", "fast", "disk"], python: `db.sadd("tags", "fast", "disk")`, go: `added, err := db.SAdd(ctx, "tags", "fast", "disk")` },
  srem: { setup: [tags], args: ["tags", ["fast"]], redis: ["SREM", "tags", "fast"], python: `db.srem("tags", "fast")`, go: `removed, err := db.SRem(ctx, "tags", "fast")` },
  smembers: { setup: [tags], args: ["tags"], redis: ["SMEMBERS", "tags"], python: `db.smembers("tags")`, go: `members, err := db.SMembers(ctx, "tags")` },
  sismember: { setup: [tags], args: ["tags", "fast"], redis: ["SISMEMBER", "tags", "fast"], python: `db.sismember("tags", "fast")`, go: `member, err := db.SIsMember(ctx, "tags", "fast")` },
  scard: { setup: [tags], args: ["tags"], redis: ["SCARD", "tags"], python: `db.scard("tags")`, go: `count, err := db.SCard(ctx, "tags")` },

  // Sorted sets
  zset: { args: ["scores", "asha", 10], redis: ["ZADD", "scores", "10", "asha"], python: `db.zset("scores", "asha", 10)`, go: `err := db.ZSet(ctx, "scores", "asha", 10)` },
  zget: { setup: scores, args: ["scores", "asha"], redis: ["ZSCORE", "scores", "asha"], python: `db.zget("scores", "asha")`, go: `score, err := db.ZGet(ctx, "scores", "asha")` },
  zscore: { setup: scores, args: ["scores", "asha"], redis: ["ZSCORE", "scores", "asha"], python: `db.zscore("scores", "asha")`, go: `score, err := db.ZScore(ctx, "scores", "asha")` },
  zincrby: { setup: scores, args: ["scores", "asha", 5], redis: ["ZINCRBY", "scores", "5", "asha"], python: `db.zincrby("scores", "asha", 5)`, go: `score, err := db.ZIncrBy(ctx, "scores", "asha", 5)` },
  zrange: { setup: scores, args: ["scores", 0, 1], redis: ["ZRANGE", "scores", "0", "1"], python: `db.zrange("scores", 0, 1)`, go: `members, err := db.ZRange(ctx, "scores", 0, 1)` },
  zrevrange: { setup: scores, args: ["scores", 0, 1, { withScores: true }], redis: ["ZRANGE", "scores", "0", "1", "REV", "WITHSCORES"], python: `db.zrevrange("scores", 0, 1, with_scores=True)`, go: `top, err := db.ZRevRangeWithScores(ctx, "scores", 0, 1)` },
  zrangebyscore: { setup: scores, args: ["scores", "(10", "+inf", { count: 10 }], redis: ["ZRANGEBYSCORE", "scores", "(10", "+inf", "LIMIT", "0", "10"], python: `db.zrangebyscore("scores", "(10", "+inf", count=10)`, go: `members, err := db.ZRangeByScore(ctx, "scores", ssdiskdb.ScoreRange{Min: "(10", Count: 10})` },
  zrevrangebyscore: { setup: scores, args: ["scores", "+inf", 20], redis: ["ZREVRANGEBYSCORE", "scores", "+inf", "20"], python: `db.zrevrangebyscore("scores", "+inf", 20)`, go: `members, err := db.ZRevRangeByScore(ctx, "scores", ssdiskdb.ScoreRange{Min: "20"})` },
  zrank: { setup: scores, args: ["scores", "asha"], redis: ["ZRANK", "scores", "asha"], python: `db.zrank("scores", "asha")`, go: `rank, err := db.ZRank(ctx, "scores", "asha")` },
  zrevrank: { setup: scores, args: ["scores", "asha"], redis: ["ZREVRANK", "scores", "asha"], python: `db.zrevrank("scores", "asha")`, go: `rank, err := db.ZRevRank(ctx, "scores", "asha")` },
  zcard: { setup: scores, args: ["scores"], redis: ["ZCARD", "scores"], python: `db.zcard("scores")`, go: `count, err := db.ZCard(ctx, "scores")` },
  zcount: { setup: scores, args: ["scores", "(10", "+inf"], redis: ["ZCOUNT", "scores", "(10", "+inf"], python: `db.zcount("scores", "(10", "+inf")`, go: `count, err := db.ZCount(ctx, "scores", "(10", "+inf")` },
  zrem: { setup: scores, args: ["scores", "asha"], redis: ["ZREM", "scores", "asha"], python: `db.zrem("scores", "asha")`, go: `removed, err := db.ZRem(ctx, "scores", "asha")` },
  zdel: { setup: scores, args: ["scores", "asha"], redis: ["ZREM", "scores", "asha"], python: `db.zdel("scores", "asha")`, go: `removed, err := db.ZDel(ctx, "scores", "asha")` },
  zremrangebyscore: { setup: scores, args: ["scores", "-inf", 25], redis: ["ZREMRANGEBYSCORE", "scores", "-inf", "25"], python: `db.zremrangebyscore("scores", "-inf", 25)`, go: `removed, err := db.ZRemRangeByScore(ctx, "scores", "-inf", "25")` },

  // Transactions
  atomic: {
    setup: [["set", "stock", 5]],
    args: [{ checks: [{ key: "stock", equals: 5 }], operations: [{ type: "incr", key: "stock", by: -1 }, { type: "set", key: "order:1", value: "reserved" }] }],
    redisNote: "Redis clients use `WATCH`, `MULTI` and `EXEC`.",
    python: `db.atomic(
    [{"type": "incr", "key": "stock", "by": -1}, {"type": "set", "key": "order:1", "value": "reserved"}],
    checks=[{"key": "stock", "equals": 5}],
)`,
    go: `result, err := db.Atomic(ctx,
	[]ssdiskdb.Check{ssdiskdb.CheckEquals("stock", 5)},
	ssdiskdb.IncrOp("stock", -1),
	ssdiskdb.SetOp("order:1", "reserved"),
)`
  },
  rateLimit: {
    args: ["api:user:1", { limit: 100, period: 60000 }],
    redisNote: "A Redis client would run a Lua script for this.",
    python: `db.rate_limit("api:user:1", limit=100, period_ms=60_000)`,
    go: `check, err := db.RateLimit(ctx, "api:user:1", ssdiskdb.RateLimitOptions{Limit: 100, Period: time.Minute})`,
    note: "When `allowed` is false, wait `retryAfter` milliseconds; a refused call changes nothing. `burst` (default `limit`) caps requests at once, and `cost: 0` checks without counting."
  },
  cas: { setup: [["set", "version", 1]], args: ["version", 1, 2], redisNote: "Redis clients use `WATCH`, `MULTI` and `EXEC`.", python: `db.cas("version", 1, 2)`, go: `swapped, err := db.Cas(ctx, "version", 1, 2)`, note: "To write only if the key does not exist, use `setnx`, or pass `undefined` (Node.js), `ssdiskdb.MISSING` (Python) or `ssdiskdb.Missing` (Go) as the expected value." },

  // JSON
  jsonset: { args: ["cart:1", { items: 2, user: { name: "Asha" } }], redis: ["JSON.SET", "cart:1", "$", '{"items":2,"user":{"name":"Asha"}}'], python: `db.jsonset("cart:1", {"items": 2, "user": {"name": "Asha"}})`, go: `err := db.JSONSet(ctx, "cart:1", "$", map[string]any{"items": 2, "user": map[string]any{"name": "Asha"}})` },
  jsonget: { setup: [doc], args: ["cart:1", "$.user.name"], redis: ["JSON.GET", "cart:1", ".user.name"], python: `db.jsonget("cart:1", "$.user.name")`, go: `name, err := db.JSONGet(ctx, "cart:1", "$.user.name")` },
  jsondel: { setup: [doc], args: ["cart:1", "$.items"], redis: ["JSON.DEL", "cart:1", "$.items"], python: `db.jsondel("cart:1", "$.items")`, go: `deleted, err := db.JSONDel(ctx, "cart:1", "$.items")` },

  // Streams
  xadd: { args: ["events", { type: "login", user: "asha" }, "1700000000000-0"], redis: ["XADD", "events", "1700000000000-0", "type", "login", "user", "asha"], python: `db.xadd("events", {"type": "login", "user": "asha"}, id="1700000000000-0")`, go: `id, err := db.XAdd(ctx, "events", "1700000000000-0", map[string]any{"type": "login", "user": "asha"})`, note: "Leave the ID out, or pass `*`, to let the server make one from the time." },
  xrange: { setup: events, args: ["events", "-", "+", 10], redis: ["XRANGE", "events", "-", "+", "COUNT", "10"], python: `db.xrange("events", "-", "+", count=10)`, go: `entries, err := db.XRange(ctx, "events", "-", "+", 10)` },
  xread: { setup: events, args: [{ events: "1-0" }, 10], redis: ["XREAD", "COUNT", "10", "STREAMS", "events", "1-0"], python: `db.xread({"events": "1-0"}, count=10)`, go: `streams, err := db.XRead(ctx, map[string]string{"events": "1-0"}, 10)`, note: "To wait for new entries, use `XREAD BLOCK` over the Redis protocol." },

  // Geospatial
  geoadd: {
    args: places.slice(1),
    redis: ["GEOADD", "places", "77.5946", "12.9716", "Bengaluru", "76.6394", "12.2958", "Mysuru"],
    python: `db.geoadd("places", [(77.5946, 12.9716, "Bengaluru"), (76.6394, 12.2958, "Mysuru")])`,
    go: `added, err := db.GeoAdd(ctx, "places",
	ssdiskdb.GeoMember{Longitude: 77.5946, Latitude: 12.9716, Member: "Bengaluru"},
	ssdiskdb.GeoMember{Longitude: 76.6394, Latitude: 12.2958, Member: "Mysuru"},
)`
  },
  geodist: { setup: [places], args: ["places", "Bengaluru", "Mysuru", "km"], redis: ["GEODIST", "places", "Bengaluru", "Mysuru", "km"], python: `db.geodist("places", "Bengaluru", "Mysuru", "km")`, go: `distance, err := db.GeoDist(ctx, "places", "Bengaluru", "Mysuru", "km")` },
  geosearch: { setup: [places], args: ["places", 77.59, 12.97, 50, "km"], redis: ["GEOSEARCH", "places", "FROMLONLAT", "77.59", "12.97", "BYRADIUS", "50", "km"], python: `db.geosearch("places", 77.59, 12.97, 50, "km")`, go: `names, err := db.GeoSearch(ctx, "places", 77.59, 12.97, 50, "km")` },

  // Bits
  setbit: { args: ["flags", 7, 1], redis: ["SETBIT", "flags", "7", "1"], python: `db.setbit("flags", 7, 1)`, go: `previous, err := db.SetBit(ctx, "flags", 7, 1)` },
  getbit: { setup: [["setbit", "flags", 7, 1]], args: ["flags", 7], redis: ["GETBIT", "flags", "7"], python: `db.getbit("flags", 7)`, go: `bit, err := db.GetBit(ctx, "flags", 7)` },
  bitcount: { setup: [["setbit", "flags", 7, 1]], args: ["flags"], redis: ["BITCOUNT", "flags"], python: `db.bitcount("flags")`, go: `count, err := db.BitCount(ctx, "flags")` },
  bitop: { setup: [["setbit", "monday", 1, 1], ["setbit", "tuesday", 2, 1]], args: ["OR", "both", ["monday", "tuesday"]], redis: ["BITOP", "OR", "both", "monday", "tuesday"], python: `db.bitop("OR", "both", "monday", "tuesday")`, go: `size, err := db.BitOp(ctx, "OR", "both", "monday", "tuesday")` },
  bitfield: {
    setup: [["setbit", "flags", 7, 1]],
    args: ["flags", [{ operation: "GET", offset: 7 }, { operation: "SET", offset: 8, value: 1 }]],
    redisNote: "`BITFIELD` is not offered to Redis clients, because this operation works on single bits.",
    python: `db.bitfield("flags", [("GET", 7), ("SET", 8, 1)])`,
    go: `results, err := db.BitField(ctx, "flags",
	ssdiskdb.BitOperation{Operation: "GET", Offset: 7},
	ssdiskdb.BitOperation{Operation: "SET", Offset: 8, Value: 1},
)`
  },

  // Distinct counters
  pfadd: { args: ["visitors", ["asha", "ravi"]], redis: ["PFADD", "visitors", "asha", "ravi"], python: `db.pfadd("visitors", "asha", "ravi")`, go: `changed, err := db.PFAdd(ctx, "visitors", "asha", "ravi")` },
  pfcount: { setup: [["pfadd", "visitors", ["asha", "ravi"]]], args: [["visitors"]], redis: ["PFCOUNT", "visitors"], python: `db.pfcount("visitors")`, go: `count, err := db.PFCount(ctx, "visitors")` },
  pfmerge: { setup: [["pfadd", "monday", ["asha", "ravi"]], ["pfadd", "tuesday", ["ravi", "mei"]]], args: ["week", ["monday", "tuesday"]], redis: ["PFMERGE", "week", "monday", "tuesday"], python: `db.pfmerge("week", "monday", "tuesday")`, go: `count, err := db.PFMerge(ctx, "week", "monday", "tuesday")` },

  // Server
  stats: { args: [], varies: true, redisNote: "Redis clients use `INFO`.", python: `db.stats()`, go: `stats, err := db.Stats(ctx)`, note: "The counters cover the work of the whole server, not only yours." },
  flush: { setup: [user], args: [], redis: ["FLUSHDB"], python: `db.flush()`, go: `err := db.Flush(ctx)`, note: "With a server ID this deletes that server ID's namespace and nothing else." },
  flushall: { setup: [user], args: [], redis: ["FLUSHALL"], python: `db.flushall()`, go: `err := db.FlushAll(ctx)` }
};

export const PAGES = [
  { file: "strings", label: "Strings", title: "String API: get, set, mget and batch calls", description: "Every SSDiskDB string operation with real requests and responses: get, set, setnx, mget, mset, batch and scan over HTTP, gRPC, Redis and the SDKs.", intro: "A string key holds one value: text, a number, any other JSON value, or raw bytes.", guide: "/features/strings/", ops: ["get", "set", "setnx", "getset", "append", "strlen", "mget", "mset", "msetnx", "mdelete", "batch", "scan"] },
  { file: "counters", label: "Counters", title: "Counter API: incr, decr, incrby and decrby", description: "Count atomically with the SSDiskDB counter operations. Real requests and responses for incr, decr, incrby and decrby over HTTP, gRPC, Redis and each SDK.", intro: "Counters are string keys that hold a whole number. Each change is one atomic step, so no count is lost when many clients write at once.", guide: "/features/strings/", ops: ["incr", "decr", "incrby", "decrby"] },
  { file: "keys", label: "Keys and expiry", title: "Keys and TTL API: del, expire, ttl, scanKeys", description: "Delete, rename, list and expire keys of any type with SSDiskDB. Real requests and responses over HTTP, gRPC, the Redis protocol, Node.js, Python and Go.", intro: "These operations work on keys of every type. Names are the ones your application uses, without any prefix.", guide: "/features/ttl-expiration/", ops: ["del", "unlink", "exists", "type", "expire", "pexpire", "expireat", "ttl", "pttl", "persist", "rename", "renamenx", "keys", "scanKeys", "randomkey", "dbsize", "getAllKeys", "getAllKeysPage"] },
  { file: "hashes", label: "Hashes", title: "Hash API: hset, hget, hgetall and hincrby", description: "Store records as fields with the SSDiskDB hash operations: hset, hget, hmget, hgetall and more, shown over HTTP, gRPC, Redis clients and every native SDK.", intro: "A hash is a set of named fields under one key. Each field is stored on its own, so reading or changing one does not touch the others.", guide: "/features/hashes/", ops: ["hset", "hmset", "hget", "hmget", "hgetall", "hdel", "hexists", "hlen", "hkeys", "hvals", "hincrby"] },
  { file: "lists", label: "Lists", title: "List API: lpush, rpush, lpop and lrange", description: "Build queues and recent-item lists with SSDiskDB list operations. Real requests and responses for push, pop and range over HTTP, gRPC, Redis and the SDKs.", intro: "A list keeps items in order. Push at one end and pop at the other, and it is a queue.", guide: "/features/lists/", ops: ["lpush", "rpush", "lpop", "rpop", "lrange", "llen", "lindex"] },
  { file: "sets", label: "Sets", title: "Set API: sadd, srem, smembers, sismember", description: "Keep unique members with SSDiskDB set operations: add, remove, list, test and count members over HTTP, gRPC, Redis libraries, Node.js, Python and Go.", intro: "A set holds each member once, in no particular order.", guide: "/features/sets/", ops: ["sadd", "srem", "smembers", "sismember", "scard"] },
  { file: "sorted-sets", label: "Sorted sets", title: "Sorted Set API: zset, zrange and zrank calls", description: "Build leaderboards and time indexes with SSDiskDB sorted sets. Every operation, with real requests and responses over HTTP, gRPC, Redis and the native SDKs.", intro: "A sorted set keeps members ordered by a number, their score. Use it for leaderboards, priorities and anything you look up by time.", guide: "/features/sorted-sets/", ops: ["zset", "zget", "zscore", "zincrby", "zrange", "zrevrange", "zrangebyscore", "zrevrangebyscore", "zrank", "zrevrank", "zcard", "zcount", "zrem", "zdel", "zremrangebyscore"] },
  { file: "transactions", label: "Transactions", title: "Transaction API: atomic writes and cas", description: "Change several SSDiskDB keys together, only if your checks hold. Real requests and responses for atomic and cas over HTTP, gRPC, Node.js, Python and Go.", intro: "Both operations take one round trip and hold no lock while your code runs. If another client changed the data first, nothing is written and the answer says so.", guide: "/features/transactions/", ops: ["atomic", "cas"] },
  { file: "rate-limiting", label: "Rate limiting", title: "Rate Limit API: rateLimit with a token bucket", description: "Limit requests per user, IP address or API key with SSDiskDB's built-in rateLimit (GCRA token bucket). Real requests and responses over HTTP, gRPC and every SDK.", intro: "One call counts a request and says whether it is allowed, how many are left and when to retry. The bucket refills smoothly, so there are no bursts at window edges.", guide: "/features/rate-limiting/", ops: ["rateLimit"] },
  { file: "json", label: "JSON documents", title: "JSON API: jsonset, jsonget and jsondel calls", description: "Store JSON documents in SSDiskDB and read or change one part by path. Real requests and responses over HTTP, gRPC, Redis clients, Node.js, Python and Go.", intro: "A JSON key holds a document that you can read and change by path: `$` is the whole document, and `$.user.name` one part of it.", guide: "/features/json/", ops: ["jsonset", "jsonget", "jsondel"] },
  { file: "streams", label: "Streams", title: "Stream API: xadd, xrange and xread calls", description: "Append events to SSDiskDB streams and read them back by ID. Real requests and responses for xadd, xrange and xread over HTTP, gRPC, Redis and the SDKs.", intro: "A stream is a log that you append to. Each entry has an ID that grows with time, so a reader can continue where it stopped.", guide: "/features/streams/", ops: ["xadd", "xrange", "xread"] },
  { file: "geospatial", label: "Geospatial", title: "Geospatial API: geoadd, geodist, geosearch", description: "Store places, measure distances and search within a radius with SSDiskDB. Real requests and responses over HTTP, gRPC, Redis clients, Node.js, Python and Go.", intro: "A geospatial key holds named places with a longitude and a latitude.", guide: "/features/geospatial/", ops: ["geoadd", "geodist", "geosearch"] },
  { file: "bits", label: "Bits", title: "Bit API: setbit, getbit, bitcount and bitop", description: "Work with single bits of a string in SSDiskDB: set, read, count and combine them. Real requests and responses over HTTP, gRPC, Redis clients and the SDKs.", intro: "These operations treat a string value as a row of bits, counted from 0.", guide: "/features/bit-operations/", ops: ["setbit", "getbit", "bitcount", "bitop", "bitfield"] },
  { file: "distinct-counters", label: "Distinct counters", title: "Distinct Count API: pfadd, pfcount, pfmerge", description: "Count unique visitors or events exactly with SSDiskDB pfadd, pfcount and pfmerge. Real requests and responses over HTTP, gRPC, Redis clients and the SDKs.", intro: "These operations count different values. They have the names of Redis's HyperLogLog, but the counts are exact, so a key grows with the number of values in it.", guide: "/features/sets/", ops: ["pfadd", "pfcount", "pfmerge"] },
  { file: "server", label: "Server", title: "Server API: stats, flush, health and metrics", description: "Read SSDiskDB server counters, check health, scrape Prometheus metrics and empty a namespace over HTTP, gRPC, Redis clients and each of the native SDKs.", intro: "Operations about the server as a whole. The two that delete everything ask for confirmation on the command line and in the dashboard, but not in an API call.", guide: "/monitoring/", ops: ["stats", "flush", "flushall"] }
];
