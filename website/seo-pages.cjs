const pages = [
  {
    path: "/features/",
    category: "Features",
    title: "SSDiskDB Features | Persistent Node.js Storage",
    description: "Explore SSDiskDB's LevelDB storage, TTL, cache, data structures, transports, and management tools with verified examples and clear implementation limits.",
    primary: "SSDiskDB features",
    secondary: ["LevelDB database features", "persistent Node.js key-value store", "SSDiskDB TTL and cache"],
    longTail: ["what features does SSDiskDB support", "LevelDB-backed JavaScript database features"],
    intent: "Feature discovery",
    intro: "SSDiskDB is an embedded JavaScript and TypeScript key-value database. This directory covers features verified in the repository, including persistent LevelDB records, TTL, a bounded in-process cache, collection APIs, and selected network transports.",
    how: "A Node.js process owns a LevelDB directory. The client exposes promise-based methods for strings and several collection families; optional dashboard, HTTP RPC, gRPC, and RESP adapters expose different subsets. Feature pages call out those differences rather than implying universal parity.",
    limits: "SSDiskDB is not a SQL database or a drop-in Redis replacement. Replication, clustering, sharding, backups, restore workflows, and a production message queue are not implemented. Some advanced structures are serialized whole values and can incur write amplification.",
    faqs: [
      ["Which storage engine does SSDiskDB use?", "LevelDB is the persistent storage engine. SSDiskDB does not use SQLite."],
      ["Are all features available on every transport?", "No. The local Node.js client has the broadest API; HTTP RPC, gRPC, and RESP each expose smaller, different subsets."]
    ],
    related: ["/features/leveldb-storage/", "/features/ttl-expiration/", "/protocols/", "/architecture/"]
  },
  {
    path: "/features/leveldb-storage/",
    category: "Features",
    title: "LevelDB Storage in SSDiskDB | Architecture",
    description: "Learn how SSDiskDB stores records in LevelDB, owns a local database directory, encodes values, and handles indexes, TTL, persistence, and limits.",
    primary: "LevelDB storage in SSDiskDB",
    secondary: ["LevelDB Node.js database", "embedded key-value storage", "disk-based JavaScript database"],
    longTail: ["how SSDiskDB stores data in LevelDB", "LevelDB storage directory for Node.js"],
    intent: "Technical research",
    intro: "SSDiskDB uses LevelDB as its on-disk key-value engine. It is an embedded database opened by the Node.js application, not a separate Redis server or a SQLite wrapper.",
    how: "The client encodes logical keys with storage-family prefixes, serializes values, and writes records to a LevelDB directory. Optional TTL metadata is accompanied by ordered index rows; selected multi-record operations use LevelDB batches. One process must own a given directory for writes.",
    example: `import { connect } from "@manojgowdain/ssdiskdb";\n\nconst db = await connect({ storagePath: "./data/ssdiskdb" });\ntry {\n  await db.set("user:42", { active: true });\n  console.log(await db.get("user:42"));\n} finally {\n  await db.close();\n}`,
    limits: "LevelDB provides local persistence, not multi-node replication or shared multi-process write coordination. Some collection families rewrite a serialized value when changed. Back up data using an application-level export or filesystem procedure designed for a closed/consistent database; SSDiskDB has no built-in backup command.",
    faqs: [
      ["Does SSDiskDB use SQLite?", "No. The configured on-disk store is LevelDB."],
      ["Can two services open the same data directory?", "No. Treat the directory as owned by one process and share access through a supported server transport."]
    ],
    related: ["/features/persistent-storage/", "/architecture/", "/features/ttl-expiration/", "/guides/how-to-install-ssdiskdb/"]
  },
  {
    path: "/features/persistent-storage/",
    category: "Features",
    title: "Persistent Storage for Node.js with SSDiskDB",
    description: "Keep JavaScript key-value records on disk across orderly restarts with SSDiskDB and LevelDB; learn setup, lifecycle, durability scope, and limits.",
    primary: "persistent Node.js key-value storage",
    secondary: ["disk-backed JavaScript database", "embedded database persistence", "LevelDB persistence"],
    longTail: ["persist Node.js data across restarts", "local persistent key-value database"],
    intent: "Evaluate persistent local storage",
    intro: "A local SSDiskDB client writes records to a LevelDB directory instead of keeping the entire database solely in JavaScript memory. Reopening the same directory lets an application read records left by a previous orderly shutdown.",
    how: "Choose a stable storage path, open it with `connect`, use the client API, and close it during shutdown. Persistence is local to that directory; a container deployment must mount a persistent volume at the configured path if data must survive container replacement.",
    example: `const db = await connect({ storagePath: "./data/app-db" });\ntry {\n  await db.set("settings:theme", "dark");\n} finally {\n  await db.close();\n}`,
    limits: "Persistence does not provide replication, automatic backups, or high availability. Do not have independent processes write to the same LevelDB directory. Validate recovery and backup procedures for the deployment rather than treating process restart as a backup strategy.",
    faqs: [
      ["Will data survive a Node.js process restart?", "Records are stored in LevelDB and are available when the same database directory is reopened, assuming the storage remains intact."],
      ["Does persistence mean SSDiskDB is a distributed database?", "No. The current storage engine is embedded and single-process-owned."]
    ],
    related: ["/features/leveldb-storage/", "/guides/how-to-run-ssdiskdb-with-docker/", "/architecture/"]
  },
  {
    path: "/features/in-memory-cache/",
    category: "Features",
    title: "SSDiskDB In-Memory Cache | Bounded LRU",
    description: "Understand SSDiskDB's optional bounded process-local LRU cache, its invalidation and TTL behavior, configuration, and how it relates to LevelDB.",
    primary: "SSDiskDB in-memory cache",
    secondary: ["bounded LRU cache for LevelDB", "Node.js database cache", "persistent cache"],
    longTail: ["enable SSDiskDB cache", "cache LevelDB records in process memory"],
    intent: "Configure and evaluate cache",
    intro: "SSDiskDB can keep a bounded LRU cache of decoded-record payloads in the current process. The cache is an optimization in front of LevelDB; it is not the source of truth and does not replace persistent storage.",
    how: "Cache capacity is configured when opening the local database. Hits refresh recency; writes, deletes, expiration changes, flushes, and namespace flushes invalidate affected entries. Expired records are not meant to be served as live values.",
    example: `const db = await connect({\n  storagePath: "./data/app-db",\n  cache: { maxEntries: 10_000 },\n});`,
    limits: "The cache is process-local and bounded by entry count, not a shared distributed cache. It does not expose a Redis protocol cache or guarantee lower latency for every workload. Measure hit rate and memory use with representative traffic before enabling it.",
    faqs: [
      ["Is the cache required for correctness?", "No. SSDiskDB correctness does not depend on the optional cache."],
      ["Is the cache shared between processes?", "No. Each process has its own in-memory cache, and the same LevelDB directory should not be opened by independent writers."]
    ],
    related: ["/use-cases/caching/", "/features/ttl-expiration/", "/performance/", "/architecture/"]
  },
  {
    path: "/features/ttl-expiration/",
    category: "Features",
    title: "TTL and Key Expiration in SSDiskDB",
    description: "Set time-to-live values, inspect remaining lifetime, update or remove expiration, and understand SSDiskDB's lazy reads and bounded cleanup worker.",
    primary: "SSDiskDB TTL",
    secondary: ["Node.js key expiration", "LevelDB TTL", "expire key in SSDiskDB"],
    longTail: ["how SSDiskDB expires keys", "check remaining TTL in Node.js"],
    intent: "Learn key expiration behavior",
    intro: "SSDiskDB supports expiration for String records and TTL metadata on several supported record writes. TTL values are expressed in milliseconds; `ttl` reports remaining time with `-1` for no expiry and `-2` for a missing or expired record.",
    how: "A record stores its expiration metadata, and the database maintains an ordered TTL index for bounded background cleanup. Reads also check expiration, so an expired key is treated as absent even before a cleanup pass removes its physical record.",
    example: `await db.set("session:abc", { userId: 42 }, { ttl: 60_000 });\nconst remainingMs = await db.ttl("session:abc");\nawait db.expire("session:abc", 120_000); // reset to 2 minutes\nawait db.persist("permanent:key"); // remove expiration`,
    limits: "TTL is not a scheduler for arbitrary jobs, and expiration timing is not a promise that a callback fires at the exact millisecond. Use explicit expiration options on writes where available; transport support varies. `expire` accepts a TTL duration in milliseconds.",
    faqs: [
      ["What does `ttl()` return for a persistent key?", "`-1` means the key exists without an expiration; `-2` means absent or expired; otherwise the result is remaining milliseconds."],
      ["Does an expired key always disappear at the exact deadline?", "It is treated as absent on reads at/after expiry and is physically removed by bounded cleanup; do not rely on exact-time background scheduling."]
    ],
    related: ["/guides/how-to-set-ttl-in-ssdiskdb/", "/features/persistent-storage/", "/use-cases/caching/"]
  },
  {
    path: "/features/batch-operations/",
    category: "Features",
    title: "Batch Operations in SSDiskDB | LevelDB Writes",
    description: "Group supported SSDiskDB set and delete operations into a LevelDB batch, reduce request overhead, and understand atomicity and transport limits.",
    primary: "SSDiskDB batch operations",
    secondary: ["LevelDB batch writes", "Node.js bulk database operations", "SSDiskDB mset mdelete"],
    longTail: ["batch writes in SSDiskDB", "bulk set and delete with LevelDB"],
    intent: "Implement bulk updates",
    intro: "SSDiskDB offers bulk helpers and a `batch` API for supported String set/delete operations. A batch can reduce per-operation overhead and is committed through LevelDB's batch mechanism.",
    how: "Build a list of set and delete records, then pass it to `db.batch`. Use `mset`, `mget`, or `mdelete` when their simpler String-oriented behavior fits. Remote gRPC requests have a configurable operation-count ceiling.",
    example: `await db.batch([\n  { type: "set", key: "job:1", value: { state: "queued" } },\n  { type: "delete", key: "job:old" },\n]);`,
    limits: "The batch API is not a general transaction engine across every collection family. `MULTI/EXEC` and `WATCH` are local and experimental, and `exec` is not an atomic Redis transaction. Check the selected transport's supported methods and limits.",
    faqs: [
      ["Are batch changes committed through LevelDB?", "The supported batch operations are submitted through a LevelDB batch."],
      ["Does `batch` provide Redis transaction semantics?", "No. The batch API and the experimental local transaction methods are distinct, and SSDiskDB does not claim Redis transaction compatibility."]
    ],
    related: ["/api/", "/grpc/", "/architecture/", "/guides/how-to-connect-ssdiskdb-using-grpc/"]
  },
  {
    path: "/features/strings/",
    category: "Features",
    title: "String Key-Value API in SSDiskDB",
    description: "Store and retrieve JSON-compatible or binary values with SSDiskDB's String API, including updates, existence checks, TTL, scans, and batching.",
    primary: "SSDiskDB string API",
    secondary: ["Node.js key-value database", "JavaScript persistent key value", "LevelDB string records"],
    longTail: ["store JSON value in SSDiskDB", "set and get a persistent Node.js key"],
    intent: "Use the core key-value API",
    intro: "The String family is SSDiskDB's primary key-value interface. Values can be JSON-compatible JavaScript values or Node.js `Buffer` instances; the logical keys are persisted in the local LevelDB store.",
    how: "Open a client, call `set` and `get`, and close it when the application is finished. String APIs also include existence, deletion, expiry, bulk operations, and prefix scans; the scan API is preferable to collecting every key for large datasets.",
    example: `await db.set("profile:42", { name: "Ravi", active: true });\nconst profile = await db.get("profile:42");\nconst found = await db.exists("profile:42");`,
    limits: "String key helpers such as `keys`, `dbsize`, and `type` are not a unified view of every advanced structure. Redis-inspired names do not imply Redis-compatible return values or error behavior.",
    faqs: [
      ["Can String values contain objects?", "Yes. JSON-compatible values are serialized; Buffers are supported as binary values."],
      ["How should a large keyspace be inspected?", "Use bounded `scan` or `streamScan` for String records, or `getAllKeysPage` for recognized storage types."]
    ],
    related: ["/features/ttl-expiration/", "/features/batch-operations/", "/api/"]
  },
  {
    path: "/features/hashes/",
    category: "Features",
    title: "Hashes in SSDiskDB | Node.js Field Records",
    description: "Use SSDiskDB hash methods to set, read, list, and delete named fields, with examples and details about HTTP, gRPC, storage, and limits.",
    primary: "SSDiskDB hashes",
    secondary: ["Node.js hash field storage", "persistent JavaScript object fields", "LevelDB hash API"],
    longTail: ["how to use hset and hget in SSDiskDB", "store hash fields in LevelDB"],
    intent: "Implement field-oriented records",
    intro: "SSDiskDB exposes field-oriented Hash methods such as `hset`, `hget`, `hgetall`, `hmget`, and `hdel`. The storage model records fields individually under a hash name.",
    how: "Pass a collection name, field, and value to `hset`; read a field with `hget` or fetch the available field map with `hgetall`. Hash methods are available locally and through HTTP RPC; only a basic subset is available over gRPC.",
    example: `await db.hset("profile:42", "role", "editor");\nconst role = await db.hget("profile:42", "role");\nconst fields = await db.hgetall("profile:42");`,
    limits: "This is not a complete Redis Hash implementation. Cross-family type metadata and Redis command parity are absent. Review the API reference for method coverage by transport before designing a remote application.",
    faqs: [
      ["Can I use Hash methods over gRPC?", "The gRPC service currently implements basic Hash get, set, and delete methods; the full local API is not available on gRPC."],
      ["Are Hash fields one serialized object?", "The current storage model is field-oriented rather than a single whole-object value."]
    ],
    related: ["/guides/how-to-use-hashes/", "/features/strings/", "/grpc/", "/rest-api/"]
  },
  {
    path: "/features/lists/",
    category: "Features",
    title: "Lists in SSDiskDB | Push, Pop, and Range",
    description: "Use SSDiskDB list operations for local queue-like collections, including left and right pushes, pops, range reads, indexing, and important limits.",
    primary: "SSDiskDB lists",
    secondary: ["Node.js list data structure", "persistent list storage", "LevelDB list operations"],
    longTail: ["use lpush and rpush with SSDiskDB", "read list values with lrange"],
    intent: "Use ordered collections",
    intro: "The local SSDiskDB client provides list methods including `lpush`, `rpush`, `lpop`, `rpop`, `lrange`, `llen`, and `lindex`. Lists preserve order and can be useful for modest application collections.",
    how: "List methods read the current serialized array, modify it, then write the updated value. This provides a simple API, but the operation cost grows with the collection because the list is stored as a whole value.",
    example: `await db.rpush("recent-events", ["created", "validated"]);\nconst events = await db.lrange("recent-events", 0, -1);\nconsole.log(events);`,
    limits: "This is not a durable distributed job queue. There are no blocking pops, consumer groups, visibility timeouts, or multi-worker coordination. Large lists can incur write amplification; gRPC does not expose list methods.",
    faqs: [
      ["Can lists be used as background job queues?", "Only for simple local experiments; SSDiskDB does not implement queue guarantees, blocking consumers, acknowledgements, or distributed workers."],
      ["Are list methods available over gRPC?", "No, the current gRPC contract does not include list methods."]
    ],
    related: ["/features/sets/", "/features/streams/", "/protocols/"]
  },
  {
    path: "/features/sets/",
    category: "Features",
    title: "Sets in SSDiskDB | Unique Collection Values",
    description: "Store unique serialized members with SSDiskDB Set methods, test membership, enumerate values, and understand collection and transport limitations.",
    primary: "SSDiskDB sets",
    secondary: ["Node.js set data structure", "persistent unique members", "LevelDB set API"],
    longTail: ["how to add values with sadd in SSDiskDB", "check set membership in Node.js"],
    intent: "Store unique collection members",
    intro: "SSDiskDB Set methods include `sadd`, `srem`, `smembers`, `sismember`, and `scard`. Members are serialized as a whole collection rather than stored as a Redis-compatible indexed set.",
    how: "Pass a collection name and an array of values to `sadd`; use `sismember` or `smembers` for reads. The implementation offers basic membership behavior, but it does not implement the broader set algebra command family.",
    example: `await db.sadd("roles", ["reader", "editor"]);\nconst isEditor = await db.sismember("roles", "editor");\nconst roles = await db.smembers("roles");`,
    limits: "Updates rewrite the collection value, so very large sets may have write amplification. The API is local and HTTP RPC; the gRPC contract does not include Set methods. This is not a Redis-compatible Set engine.",
    faqs: [
      ["Does SSDiskDB support set intersection and union?", "The current Set API provides basic add/remove/membership/cardinality methods, not the full Redis set-algebra command family."],
      ["Are Set operations available through gRPC?", "No. Use the local API or supported HTTP RPC methods."]
    ],
    related: ["/features/lists/", "/features/sorted-sets/", "/rest-api/"]
  },
  {
    path: "/features/sorted-sets/",
    category: "Features",
    title: "Sorted Sets in SSDiskDB | Scores and Ranks",
    description: "Use SSDiskDB sorted-set methods to associate members with numeric scores, inspect order and rank, and understand storage and transport constraints.",
    primary: "SSDiskDB sorted sets",
    secondary: ["Node.js score-ranked collection", "LevelDB sorted-set API", "persistent member scores"],
    longTail: ["add a score with zset in SSDiskDB", "get sorted-set rank in Node.js"],
    intent: "Store and rank scored members",
    intro: "The SSDiskDB sorted-set API associates members with numeric scores. Local methods include `zset`, `zget`, `zrange`, `zrank`, `zscore`, `zcard`, and delete operations.",
    how: "Write a member's score with `zset`; call `zrange` to read members in score order or `zscore` to retrieve one score. The current implementation iterates and sorts matching records for range-style methods.",
    example: `await db.zset("leaderboard", "team-a", 120);\nawait db.zset("leaderboard", "team-b", 95);\nconst top = await db.zrange("leaderboard", 0, 1);`,
    limits: "Score-bound and lexicographic command families are not implemented. Local and HTTP APIs are broader than gRPC, which supports only basic get/set/delete. Large range operations scan and sort members rather than using a dedicated score index.",
    faqs: [
      ["Does `zrange` return members sorted by score?", "Yes, the current implementation orders entries by score and then member name."],
      ["Does SSDiskDB match Redis ZSET behavior?", "No. The API is Redis-inspired but has a smaller method set and different semantics."]
    ],
    related: ["/features/sets/", "/features/batch-operations/", "/grpc/"]
  },
  {
    path: "/features/bit-operations/",
    category: "Features",
    title: "Bit Operations and Bitfields in SSDiskDB",
    description: "Learn which bitmap and bitfield calls SSDiskDB implements, see Node.js examples, and review the differences from Redis bitfield semantics.",
    primary: "SSDiskDB bit operations",
    secondary: ["Node.js bitmap storage", "setbit getbit bitcount", "JavaScript bitfield API"],
    longTail: ["use setbit in SSDiskDB", "read a bitfield offset with Node.js"],
    intent: "Use bit-level operations",
    intro: "The local and HTTP APIs include `setbit`, `getbit`, `bitcount`, `bitop`, and a limited `bitfield` method. Bitmap-like records share String storage.",
    how: "Bit methods operate on bit offsets in the encoded value. `bitfield` currently accepts `GET`, `SET`, and `INCRBY` operations on offsets; `bitop` supports AND, OR, and XOR across supported source keys.",
    example: `await db.setbit("flags", 4, 1);\nconst enabled = await db.getbit("flags", 4);\nconst count = await db.bitcount("flags");`,
    limits: "This is not Redis bitfield compatibility: integer widths, signedness, overflow rules, and complete command options are absent. The methods are not in the gRPC or RESP command surface.",
    faqs: [
      ["Are bitmaps a distinct key type in the explorer?", "Bitmap-like records use String storage and are reported as Strings."],
      ["Does `bitfield` support signed integer encodings?", "No. Only the documented limited GET, SET, and INCRBY offset operations are implemented."]
    ],
    related: ["/features/strings/", "/api/", "/protocols/"]
  },
  {
    path: "/features/geospatial/",
    category: "Features",
    title: "Geospatial Methods in SSDiskDB",
    description: "Store longitude and latitude members and calculate distances or radius matches with SSDiskDB's geospatial methods and documented limits.",
    primary: "SSDiskDB geospatial API",
    secondary: ["Node.js geospatial key-value storage", "geoadd geodist geosearch", "Haversine distance"],
    longTail: ["calculate member distance with SSDiskDB", "search coordinates by radius in Node.js"],
    intent: "Use basic geospatial lookups",
    intro: "SSDiskDB provides `geoadd`, `geodist`, and `geosearch` for small geospatial collections. Distance is calculated from stored longitude/latitude pairs with a Haversine calculation.",
    how: "Add members with coordinate objects, then request distance between two members or search around a supplied coordinate and radius. Distances can be requested in meters, kilometers, or miles.",
    example: `await db.geoadd("stores", [\n  { longitude: -73.98, latitude: 40.75, member: "north" },\n  { longitude: -73.95, latitude: 40.72, member: "south" },\n]);\nconst km = await db.geodist("stores", "north", "south", "km");`,
    limits: "This is not a spatial index or a full Redis GEO implementation. Search traverses the stored collection, and the feature is not exposed through gRPC or RESP. It is best suited to small application datasets.",
    faqs: [
      ["Which distance units are supported?", "The methods support meters, kilometers, and miles."],
      ["Does geosearch use a geographic index?", "No. The current implementation calculates distances over stored entries."]
    ],
    related: ["/features/json/", "/features/streams/", "/api/"]
  },
  {
    path: "/features/json/",
    category: "Features",
    title: "JSON Documents in SSDiskDB | Node.js API",
    description: "Store JSON-compatible documents and read or update simple paths with SSDiskDB's jsonset, jsonget, and jsondel methods, with examples.",
    primary: "SSDiskDB JSON API",
    secondary: ["Node.js JSON document storage", "persistent JSON key-value store", "jsonset jsonget"],
    longTail: ["how to store JSON in SSDiskDB", "update a JSON path in Node.js database"],
    intent: "Store and query JSON documents",
    intro: "The local and HTTP APIs provide `jsonset`, `jsonget`, and `jsondel` for JSON-compatible documents. A document is stored under a JSON-family key and supports whole-document operations plus simple dot paths.",
    how: "Write a complete document with the default `$` path. To read or update a simple nested property, supply a path such as `$.account.status`. The implementation traverses path segments in the JavaScript document.",
    example: `await db.jsonset("user:42", { account: { status: "active" } });\nconst status = await db.jsonget("user:42", "$.account.status");\nawait db.jsonset("user:42", "paused", "$.account.status");`,
    limits: "This is not RedisJSON and does not implement its path language, indexing, or module behavior. Reads and updates operate on serialized whole documents; gRPC and RESP do not expose these methods.",
    faqs: [
      ["Does SSDiskDB support RedisJSON paths?", "No. It supports whole documents and simple dot paths, not RedisJSON syntax."],
      ["Can I use JSON methods over gRPC?", "No. Use the local client or supported HTTP RPC endpoint."]
    ],
    related: ["/guides/how-to-store-json/", "/features/strings/", "/rest-api/"]
  },
  {
    path: "/features/streams/",
    category: "Features",
    title: "Streams in SSDiskDB | Append and Read Entries",
    description: "Append records and read ranges with SSDiskDB stream methods, with Node.js examples and clear limits around consumer groups and persistence costs.",
    primary: "SSDiskDB streams",
    secondary: ["Node.js append-only event records", "xadd xrange xread", "persistent stream API"],
    longTail: ["append an event with xadd in SSDiskDB", "read stream entries with xrange"],
    intent: "Store and query event entries",
    intro: "SSDiskDB includes `xadd`, `xrange`, and `xread` methods for stream-like records. Entries carry an ID and a fields object and are stored as a serialized collection.",
    how: "Append fields with `xadd`; the API can generate an ID if `*` is passed or no ID is provided. `xrange` filters entries by IDs and optionally limits the count. `xread` performs range reads for provided streams.",
    example: `const id = await db.xadd("audit", { action: "login", userId: 42 });\nconst events = await db.xrange("audit", "-", "+", 100);`,
    limits: "Consumer groups, ACK, blocking reads, trimming, and full Stream ID validation are absent. Whole-value serialization makes large streams expensive to update. The API is local and HTTP RPC, not gRPC or RESP.",
    faqs: [
      ["Are stream consumer groups supported?", "No. Consumer groups and acknowledgment workflows are not implemented."],
      ["Is SSDiskDB Streams a Redis Streams replacement?", "No. This is a limited stream-like API with different storage and command semantics."]
    ],
    related: ["/features/publish-subscribe/", "/features/lists/", "/architecture/"]
  },
  {
    path: "/features/publish-subscribe/",
    category: "Features",
    title: "Local Pub/Sub Messaging in SSDiskDB",
    description: "Publish messages to local SSDiskDB subscribers with the in-process broker, learn the API lifecycle, and understand why it is not a message queue.",
    primary: "SSDiskDB Pub/Sub",
    secondary: ["in-process Node.js publish subscribe", "local event messaging", "JavaScript Pub/Sub API"],
    longTail: ["publish and subscribe to SSDiskDB messages", "local Node.js Pub/Sub example"],
    intent: "Evaluate local event messaging",
    intro: "SSDiskDB provides local `publish`, `subscribe`, and pattern-subscription methods backed by an in-process broker. It lets clients using the local process API deliver messages to current listeners.",
    how: "Subscribe with a callback before publishing. The returned subscription can be unsubscribed; the client also tracks subscriptions for its own unsubscribe and close lifecycle. Delivery occurs synchronously within the process broker.",
    example: `const sub = await db.subscribe("orders", message => {\n  console.log("received:", message);\n});\nawait db.publish("orders", "created");\nsub.unsubscribe();`,
    limits: "Messages are not persisted, replayed, or delivered across processes. Remote HTTP Pub/Sub callbacks are explicitly unsupported, and gRPC/RESP do not provide this local API. Do not use it as a durable broker or job queue.",
    faqs: [
      ["Does Pub/Sub work across Node.js processes?", "No. The broker and subscribers are held in memory in one process."],
      ["Are messages stored for offline subscribers?", "No. Pub/Sub is live callback delivery, not a persistent event log."]
    ],
    related: ["/guides/how-to-use-pubsub/", "/features/streams/", "/use-cases/"]
  },
  {
    path: "/protocols/",
    category: "Protocols",
    title: "SSDiskDB Protocols | HTTP RPC, gRPC, and RESP",
    description: "Compare SSDiskDB's HTTP RPC, gRPC, and limited RESP2 surfaces, including authentication, supported method differences, TLS options, and limitations.",
    primary: "SSDiskDB protocols",
    secondary: ["SSDiskDB gRPC API", "SSDiskDB HTTP RPC", "SSDiskDB RESP2 listener"],
    longTail: ["which protocols does SSDiskDB support", "connect to SSDiskDB over gRPC or HTTP"],
    intent: "Compare network interfaces",
    intro: "SSDiskDB has several network interfaces, but they are adapters over its embedded database rather than interchangeable clients with full feature parity. Choose a transport based on the methods, authentication, and deployment model you need.",
    how: "HTTP RPC uses an SSDiskDB-specific action/argument request. gRPC uses the checked-in Protocol Buffers contract and authenticated metadata. The optional RESP listener accepts a limited RESP2 command subset; it is not a full Redis server.",
    limits: "There is no REST resource API, MCP server, RESP3 support, or shared method parity across transports. The embedded LevelDB directory remains owned by one server process. Review each transport page before exposing it to a network.",
    faqs: [
      ["Does SSDiskDB expose a standard REST API?", "No. Its HTTP endpoint is an SSDiskDB-specific JSON RPC interface, not a general REST resource API."],
      ["Can I use a Redis client against SSDiskDB?", "Only clients compatible with the implemented limited RESP2 subset may work; full Redis command and protocol compatibility is not claimed."]
    ],
    related: ["/grpc/", "/rest-api/", "/resp/", "/security/tls/"]
  },
  {
    path: "/api/",
    category: "API",
    title: "SSDiskDB API Reference | Node.js and Remote Calls",
    description: "Find SSDiskDB's local Node.js API and compare remote HTTP RPC and gRPC coverage, with examples and links to supported methods and transports.",
    primary: "SSDiskDB API",
    secondary: ["Node.js database API", "SSDiskDB HTTP API", "SSDiskDB gRPC methods"],
    longTail: ["SSDiskDB API methods by transport", "use SSDiskDB from a Node.js application"],
    intent: "Find API methods",
    intro: "The public Node.js client is the broadest SSDiskDB API. It includes String operations and local collection, expiration, scan, cache, and management features. Remote transports intentionally expose narrower method sets.",
    how: "Install the scoped package and call `connect` for a local LevelDB-backed client. A remote HTTP client uses the server's authenticated RPC endpoint; gRPC clients call only methods in the checked-in protobuf contract. API signatures and response semantics are documented in the repository reference.",
    example: `import { connect } from "@manojgowdain/ssdiskdb";\n\nconst db = await connect({ storagePath: "./data/app" });\ntry {\n  await db.set("health:ready", true);\n  console.log(await db.get("health:ready"));\n} finally {\n  await db.close();\n}`,
    limits: "Redis-inspired names do not guarantee Redis behavior. HTTP RPC is not REST, and remote methods such as Pub/Sub callbacks and lifecycle operations are not generally available. Check the transport summary for each method family.",
    faqs: [
      ["Where is the complete method reference?", "See the repository's API reference and the in-site pages for major methods and data structures."],
      ["Are all local methods available remotely?", "No. HTTP RPC and gRPC support different subsets, and unsupported operations reject rather than silently succeeding."]
    ],
    related: ["/sdks/nodejs/", "/rest-api/", "/grpc/", "/features/"]
  },
  {
    path: "/grpc/",
    category: "Protocols",
    title: "SSDiskDB gRPC API | Methods, Auth, and TLS",
    description: "Connect to SSDiskDB over authenticated gRPC, review its protobuf method coverage, configure TLS or mTLS, and understand transport limitations.",
    primary: "SSDiskDB gRPC",
    secondary: ["Node.js gRPC database", "SSDiskDB protobuf API", "gRPC database authentication"],
    longTail: ["connect to SSDiskDB using gRPC", "SSDiskDB gRPC client TLS setup"],
    intent: "Integrate with the gRPC transport",
    intro: "SSDiskDB's gRPC service is defined in `proto/ssdiskdb.proto`. It offers authenticated request metadata and a smaller remote API than the local client; the browser dashboard remains HTTP.",
    how: "Start a gRPC listener, register the calling server identity and API key, then create a client using `grpcTarget`, `apiKey`, and `serverId`. Optional client TLS configuration is supplied with `grpcTls`; the server can also require client certificates.",
    example: `const db = await connect({\n  grpcTarget: "localhost:8972",\n  apiKey: process.env.SSDISKDB_API_KEY,\n  serverId: "app-server",\n});\ntry {\n  await db.set("order:123", { state: "ready" });\n} finally {\n  await db.close();\n}`,
    limits: "The gRPC service exposes selected String, bulk/batch, basic Hash and Sorted Set, scan, paginated key listing, metrics, and flush calls. Lists, Sets, JSON, Streams, geospatial, and Pub/Sub are not in the service. Insecure gRPC should not be exposed outside a trusted network.",
    faqs: [
      ["Does gRPC expose the whole SSDiskDB API?", "No. Only the RPCs in the versioned protobuf contract are supported."],
      ["Does gRPC use TLS by default?", "No. Configure server and client TLS explicitly before using the listener on an untrusted network."]
    ],
    related: ["/guides/how-to-connect-ssdiskdb-using-grpc/", "/protocols/", "/security/tls/", "/api/"]
  },
  {
    path: "/rest-api/",
    category: "API",
    title: "SSDiskDB HTTP API | Authenticated JSON RPC",
    description: "Use SSDiskDB's HTTP JSON RPC carefully: learn its request shape, API-key headers, namespaced calls, supported methods, and why it is not REST.",
    primary: "SSDiskDB HTTP API",
    secondary: ["SSDiskDB REST API alternative", "HTTP JSON RPC database", "Node.js database HTTP endpoint"],
    longTail: ["call SSDiskDB over HTTP", "SSDiskDB HTTP API authentication headers"],
    intent: "Call the HTTP interface",
    intro: "The HTTP interface accepts SSDiskDB-specific action/argument RPC requests. Although developers may search for a REST API, this endpoint is not a resource-oriented REST API and should be described as HTTP RPC.",
    how: "For remote access, send an API key and registered server ID with requests. Calls are dispatched through a server-side allowlist and non-Local requests are namespace-scoped. The dashboard also uses HTTP routes for its own UI and administration.",
    example: `await fetch("https://db.example.com/api/rpc", {\n  method: "POST",\n  headers: {\n    "Content-Type": "application/json",\n    "X-API-Key": process.env.SSDISKDB_API_KEY,\n    "X-Server-Id": "app-server",\n  },\n  body: JSON.stringify({ action: "get", args: ["cart:42"] }),\n});`,
    limits: "Do not send credentials from browser JavaScript or expose this endpoint without network and TLS controls. HTTP does not preserve callback subscriptions or transaction state. The API is not OpenAPI-described, generic REST, or method-equivalent to the local client.",
    faqs: [
      ["Is this a standard REST API?", "No. It is an SSDiskDB-specific JSON RPC endpoint that accepts an action and argument array."],
      ["How is a remote call authorized?", "Remote calls require the registered API key and server ID headers; unregistered identities are denied."]
    ],
    related: ["/guides/how-to-use-http-api/", "/security/authentication/", "/grpc/", "/protocols/"]
  },
  {
    path: "/resp/",
    category: "Protocols",
    title: "SSDiskDB RESP2 Listener | Supported Commands",
    description: "Learn how to enable SSDiskDB's optional limited RESP2 listener, which command families it accepts, and the authentication and TLS rules.",
    primary: "SSDiskDB RESP2",
    secondary: ["RESP2 server for Node.js", "Redis protocol subset", "SSDiskDB RESP listener"],
    longTail: ["connect a RESP2 client to SSDiskDB", "configure SSDiskDB RESP TLS and password"],
    intent: "Evaluate RESP client compatibility",
    intro: "SSDiskDB includes an optional RESP2 listener that accepts a subset of Redis-style array and bulk-string commands. It is an adapter over SSDiskDB data, not a claim of full Redis protocol or command compatibility.",
    how: "Start the listener only when needed. It binds to loopback by default; a non-loopback bind requires both a password and TLS certificates. The server processes commands from the implemented RESP subset.",
    example: `const db = await connect({ storagePath: "./data", startRespServer: true,\n  resp: { host: "127.0.0.1", port: 6380 } });`,
    limits: "RESP3, Redis ACL, full handshake/command coverage, and RESP Pub/Sub subscriptions are absent. Non-loopback listeners require password and TLS. Validate each client command against the supported list before migrating workloads.",
    faqs: [
      ["Is SSDiskDB Redis-compatible?", "No. RESP2 coverage is limited and SSDiskDB does not promise Redis command, persistence, or operational compatibility."],
      ["Can RESP bind publicly without TLS?", "No. Non-loopback listener startup requires both a password and TLS certificates."]
    ],
    related: ["/protocols/", "/security/tls/", "/use-cases/redis-alternative/", "/architecture/"]
  },
  {
    path: "/security/",
    category: "Security",
    title: "SSDiskDB Security | Authentication and Transport",
    description: "Review SSDiskDB's API-key identity checks, dashboard roles, TLS options, first-run account setup, and known security limitations before deployment.",
    primary: "SSDiskDB security",
    secondary: ["database API authentication", "LevelDB TLS configuration", "SSDiskDB access control"],
    longTail: ["secure an SSDiskDB server", "SSDiskDB authentication and TLS options"],
    intent: "Assess deployment security",
    intro: "SSDiskDB has separate security surfaces for dashboard accounts and sessions, remote API identities, and transport encryption (TLS). They are not interchangeable controls. There is no built-in dashboard login: the admin account is created first with the CLI or a one-time setup link.",
    how: "Remote HTTP and gRPC clients use registered API keys and server IDs. Dashboard accounts have role-based checks. gRPC, dashboard HTTPS, and RESP TLS are configured through their server APIs. Client-side value encryption was removed; protect stored data with disk encryption and file permissions.",
    limits: "The current dashboard uses unsalted SHA-256 password hashes, without login rate limiting or a persistent audit log. Do not expose plaintext transports or administrative identities to untrusted networks.",
    faqs: [
      ["Does API-key authorization replace TLS?", "No. Authentication identifies a caller; TLS protects data in transit. Use both where the network is not trusted."],
      ["Does SSDiskDB provide a persistent security audit log?", "No. A persistent admin audit trail and login throttling are not implemented."]
    ],
    related: ["/security/tls/", "/security/authentication/", "/grpc/", "/rest-api/"]
  },
  {
    path: "/security/tls/",
    category: "Security",
    title: "SSDiskDB TLS and HTTPS Configuration",
    description: "Configure TLS for SSDiskDB dashboard HTTPS, gRPC, or RESP listeners, including certificate inputs, optional mTLS, and transport-specific caveats.",
    primary: "SSDiskDB TLS",
    secondary: ["HTTPS for SSDiskDB dashboard", "gRPC TLS database", "RESP TLS certificate"],
    longTail: ["enable HTTPS in SSDiskDB", "configure mutual TLS for SSDiskDB gRPC"],
    intent: "Configure encrypted transports",
    intro: "TLS options differ by listener. The dashboard accepts HTTPS key/certificate settings, gRPC accepts server credentials and optional mutual TLS, and the RESP listener can be configured with TLS and client-certificate verification.",
    how: "Load protected certificate files in the server process and pass them to the relevant listener API. For gRPC clients, configure a trusted root certificate and, when mTLS is required, the client key and certificate. Keep credentials outside source control.",
    example: `const db = await connect({ storagePath: "./data" });\nawait db.startDashboard(8971, {\n  key: readFileSync("server-key.pem"),\n  cert: readFileSync("server-cert.pem"),\n});`,
    limits: "HTTPS support does not add automatic HTTP-to-HTTPS redirects or certificate renewal. The CLI has no general dashboard TLS flag; use the programmatic API or a carefully configured reverse proxy. TLS protects data in transit only; use disk encryption for data at rest.",
    faqs: [
      ["Does the dashboard support HTTPS?", "Yes, through `startDashboard(port, tlsOptions)` with key and certificate material."],
      ["Does gRPC use TLS automatically?", "No. Configure server and client TLS explicitly."]
    ],
    related: ["/guides/how-to-enable-tls/", "/grpc/", "/resp/", "/security/"]
  },
  {
    path: "/security/authentication/",
    category: "Security",
    title: "SSDiskDB Authentication and Access Control",
    description: "Understand SSDiskDB dashboard roles and remote API-key/server-ID checks, how namespaces are selected, and which access-control features are absent.",
    primary: "SSDiskDB authentication",
    secondary: ["database API key access control", "dashboard role-based access", "server identity authorization"],
    longTail: ["configure SSDiskDB API authentication", "restrict remote database access by server ID"],
    intent: "Configure authentication",
    intro: "SSDiskDB separates dashboard login from application transport authorization. Dashboard users can have roles; remote HTTP and gRPC requests identify themselves with a registered server ID and API key.",
    how: "Register the expected caller in the database-owning server, retain its API key securely, then send the key and server ID with remote calls. A non-Local identity receives a namespace-scoped client; the special Local identity accesses the unscoped database and must be restricted.",
    example: `const db = await connect({\n  grpcTarget: "db.internal:8972",\n  apiKey: process.env.SSDISKDB_API_KEY,\n  serverId: "orders-service",\n});`,
    limits: "Dashboard role checks do not replace transport API-key validation. Password hashes are unsalted SHA-256, sessions are in memory, and rate limiting and persistent audit logs are absent. Plan network controls and secret rotation for deployment.",
    faqs: [
      ["Are dashboard accounts the same as API-key identities?", "No. Dashboard login and application transport authorization are separate authentication surfaces."],
      ["What does the `Local` server identity mean?", "It is a special registered identity that accesses the unscoped database; keep its credentials restricted to trusted administrators."]
    ],
    related: ["/security/tls/", "/rest-api/", "/grpc/", "/dashboard/"]
  },
  {
    path: "/cli/",
    category: "Developer Tools",
    title: "SSDiskDB CLI Reference | Local and Remote Commands",
    description: "Install and use the SSDiskDB CLI to start services, manage credentials and identities, inspect TTL, and invoke allowlisted data methods.",
    primary: "SSDiskDB CLI",
    secondary: ["Node.js database CLI", "ssdiskdb db call", "SSDiskDB server management"],
    longTail: ["how to start SSDiskDB from the command line", "call an SSDiskDB API method from CLI"],
    intent: "Operate SSDiskDB from the terminal",
    intro: "The `ssdiskdb` CLI provides local startup and management commands, TTL utilities, and allowlisted data method calls. Remote data operations require an API key and registered server identity.",
    how: "Use `ssdiskdb start` to open a local database and start the dashboard/gRPC listeners, optionally adding RESP. `db methods` lists callable operations; `db call` accepts a method name and one JSON array of arguments.",
    example: `npx ssdiskdb start --path ./data --port 8971 --grpc-port 8972\nnpx ssdiskdb db call set '["cart:42",{"items":2}]' --path ./data\nnpx ssdiskdb ttl cart:42 --path ./data`,
    limits: "There is no CLI for backup/restore, cluster management, replication, service restart, or arbitrary shell automation. Local start listeners may bind beyond loopback; protect network access and configure TLS/authentication before exposure.",
    faqs: [
      ["Can the CLI call a remote database?", "Yes. `db call` supports HTTP or gRPC when supplied the API key and server ID."],
      ["Does the CLI manage backups?", "No. There is no built-in backup or restore command."]
    ],
    related: ["/guides/how-to-install-ssdiskdb/", "/dashboard/", "/api/", "/protocols/"]
  },
  {
    path: "/dashboard/",
    category: "Developer Tools",
    title: "SSDiskDB Dashboard | Key Explorer and Operations",
    description: "Explore SSDiskDB's authenticated dashboard, paginated key browser, role-aware data operations, server management, and metrics limitations.",
    primary: "SSDiskDB dashboard",
    secondary: ["Node.js database web dashboard", "SSDiskDB key explorer", "database operations UI"],
    longTail: ["open the SSDiskDB dashboard", "inspect LevelDB keys in SSDiskDB"],
    intent: "Use the web dashboard",
    intro: "The dashboard is an HTTP UI served by the application process. It offers authentication, key paging and filters, an allowlisted Data Operations panel, server management, and basic process-wide database counters.",
    how: "Start it through `connect({ startDashboard: true })` or the CLI, then authenticate with a configured dashboard account. The explorer requests bounded pages; it does not connect directly to LevelDB from the browser.",
    example: `const db = await connect({\n  storagePath: "./data",\n  startDashboard: true,\n  dashboardPort: 8971,\n});\nconsole.log("Dashboard at http://localhost:8971");`,
    limits: "The dashboard is not an observability platform or backup console. Metrics are process-wide counters; there is no audit log, login throttling, cluster control, backup/restore UI, or dedicated editor for each advanced structure. Create the admin account with the CLI or the one-time setup link before first use.",
    faqs: [
      ["Does the dashboard expose every data method?", "The Data Operations catalog presents supported allowlisted methods; availability depends on the selected transport."],
      ["Are dashboard metrics per namespace?", "No. Current counters are process-wide."]
    ],
    related: ["/cli/", "/security/", "/features/", "/monitoring/"]
  },
  {
    path: "/sdks/",
    category: "SDKs",
    title: "SSDiskDB SDKs | JavaScript and TypeScript",
    description: "Find supported SSDiskDB client packages for Node.js, JavaScript, and TypeScript, plus transport notes and integrations the project does not ship.",
    primary: "SSDiskDB SDKs",
    secondary: ["SSDiskDB Node.js client", "JavaScript LevelDB SDK", "TypeScript database package"],
    longTail: ["which language SDKs does SSDiskDB support", "install SSDiskDB JavaScript client"],
    intent: "Choose an SDK",
    intro: "The maintained client surface in this repository is a JavaScript/TypeScript package for Node.js, with npm and JSR package entry points. Network protocols do not imply that official client SDKs exist for other languages.",
    how: "Install the npm package for Node.js or use the JSR package with Deno where its native LevelDB dependency is supported. Import `connect`, choose a local path or configured remote transport, and close clients when finished.",
    example: `import { connect } from "@manojgowdain/ssdiskdb";\nconst db = await connect({ storagePath: "./data" });\nawait db.set("hello", "world");\nawait db.close();`,
    limits: "This repository does not ship official Python, Rust, Java, or Go SDKs, nor dedicated Express/Fastify plugins. gRPC can be called using generated clients, but that is not equivalent to a maintained language SDK or full API parity.",
    faqs: [
      ["Is there a Python SDK?", "No official Python SDK is present in this repository."],
      ["Is the Node.js package TypeScript-compatible?", "Yes. The package ships TypeScript declarations and supports JavaScript/TypeScript imports."]
    ],
    related: ["/sdks/nodejs/", "/api/", "/grpc/", "/guides/how-to-install-ssdiskdb/"]
  },
  {
    path: "/sdks/nodejs/",
    category: "SDKs",
    title: "SSDiskDB Node.js SDK | Install and Connect",
    description: "Install the SSDiskDB Node.js package, open a LevelDB-backed local client, use its typed API, and learn the differences among remote transports.",
    primary: "SSDiskDB Node.js SDK",
    secondary: ["JavaScript key-value database package", "TypeScript LevelDB client", "Node.js persistent storage"],
    longTail: ["connect SSDiskDB from Node.js", "install the SSDiskDB TypeScript client"],
    intent: "Install and use the Node.js client",
    intro: "The SSDiskDB Node.js package is the primary language SDK in this repository. It includes TypeScript declarations and a promise-based client for LevelDB-backed local storage plus selected remote transports.",
    how: "Install from npm, import `connect`, open a stable directory, and wrap client use in `try/finally` so the database closes cleanly. The JSR module is another package entry point; verify platform support for its native LevelDB dependency.",
    example: `npm install @manojgowdain/ssdiskdb\n\nimport { connect } from "@manojgowdain/ssdiskdb";\nconst db = await connect({ storagePath: "./data/app" });\ntry {\n  await db.set("user:42", { active: true });\n} finally {\n  await db.close();\n}`,
    limits: "A local client owns the LevelDB directory; do not open the same write path from independent processes. Remote HTTP and gRPC APIs have smaller method coverage than the local Node client.",
    faqs: [
      ["Does the package include TypeScript types?", "Yes, the npm package declares TypeScript declaration entry points."],
      ["Can I use the same local LevelDB path from multiple app workers?", "No. Use one process as owner and call it through an appropriate network transport."]
    ],
    related: ["/sdks/", "/api/", "/architecture/", "/guides/how-to-install-ssdiskdb/"]
  },
  {
    path: "/architecture/",
    category: "Architecture",
    title: "SSDiskDB Architecture | Embedded LevelDB Design",
    description: "Understand SSDiskDB's LevelDB core, record encoding, TTL index, optional cache, local broker, and single-process ownership model.",
    primary: "SSDiskDB architecture",
    secondary: ["LevelDB embedded database architecture", "Node.js storage engine design", "SSDiskDB record encoding"],
    longTail: ["how SSDiskDB is architected", "single-process LevelDB ownership in Node.js"],
    intent: "Understand implementation architecture",
    intro: "SSDiskDB embeds LevelDB inside a Node.js process. A local client performs reads and writes against that store; dashboard, HTTP RPC, gRPC, and RESP act as adapters rather than independent databases.",
    how: "Core modules provide storage-key encodings, record serialization, a SQLite configuration store for accounts and allowed servers, per-key in-process locks, TTL index cleanup, optional bounded cache, and metrics. The Pub/Sub broker is also process-local. Transport implementations expose separate API subsets.",
    example: `Application -> SSDiskDB client -> DatabaseCore -> LevelDB\n                         |-> TTL index and cleanup worker\n                         |-> optional bounded LRU cache\n                         |-> HTTP RPC / gRPC / RESP adapters`,
    limits: "Locks do not coordinate multiple processes. Some collection families rewrite whole serialized values, and the adapters do not introduce replication or distributed transactions. Redis replication, cluster, Sentinel, and persistence-file compatibility are not implied.",
    faqs: [
      ["Is SSDiskDB a standalone database server?", "It is an embedded library by default; the application can start optional network listeners."],
      ["Does an HTTP or gRPC server create a second storage engine?", "No. Those interfaces operate through the same database-owning process and LevelDB core."]
    ],
    related: ["/features/leveldb-storage/", "/features/persistent-storage/", "/protocols/", "/performance/"]
  },
  {
    path: "/performance/",
    category: "Architecture",
    title: "SSDiskDB Performance | Benchmarking and Trade-offs",
    description: "Evaluate SSDiskDB with workload-specific benchmarks and understand cache, serialization, LevelDB, transport, and write-amplification trade-offs.",
    primary: "SSDiskDB performance",
    secondary: ["LevelDB Node.js benchmark", "persistent database latency", "SSDiskDB performance testing"],
    longTail: ["benchmark SSDiskDB for my workload", "measure LevelDB cache hit rate and latency"],
    intent: "Evaluate performance",
    intro: "SSDiskDB performance depends on the LevelDB workload, filesystem, value sizes, serialization, cache hit rate, transport, and collection update patterns. A benchmark from another machine is not a guarantee for your deployment.",
    how: "Benchmark representative key sizes and read/write mixes on the target filesystem. Compare local API with each intended transport, include cold and warm cache runs, and test collection growth because several advanced structures are rewritten as whole values.",
    example: `npm run benchmark\n\n# Review the benchmark setup and captured environment before comparing results.`,
    limits: "The repository's historical benchmark report is descriptive, not a service-level objective or universal comparison. SSDiskDB is not an in-memory Redis replacement; do not infer superiority without measuring equivalent durability and workload semantics.",
    faqs: [
      ["Will enabling the cache always improve performance?", "No. Measure cache hit rate, memory use, and the actual workload before enabling it."],
      ["Does SSDiskDB provide a production monitoring exporter?", "No. It exposes basic process-wide counters, not a full metrics-export or tracing system."]
    ],
    related: ["/features/in-memory-cache/", "/architecture/", "/monitoring/", "/use-cases/caching/"]
  },
  {
    path: "/monitoring/",
    category: "Operations",
    title: "SSDiskDB Monitoring | Available Runtime Statistics",
    description: "Inspect SSDiskDB's health endpoint and process-wide counters, learn what the dashboard reports, and identify monitoring and metrics features not implemented.",
    primary: "SSDiskDB monitoring",
    secondary: ["database runtime statistics", "SSDiskDB health endpoint", "Node.js LevelDB monitoring"],
    longTail: ["monitor SSDiskDB reads and writes", "which metrics does SSDiskDB expose"],
    intent: "Monitor a running service",
    intro: "SSDiskDB provides a health endpoint and basic runtime counters that can help an operator confirm availability and observe broad database activity. It is not a complete observability suite.",
    how: "The dashboard shows cumulative database read/write counters from `stats()`. The service health route is available over HTTP. Integrate these signals with your process manager and external monitoring stack for alerting and uptime checks.",
    example: `const stats = await db.stats();\nconsole.log({ reads: stats.reads, writes: stats.writes });`,
    limits: "Metrics are process-wide, not per namespace. CPU, memory, disk-capacity, latency histograms, traces, Prometheus export, and persistent audit events are not provided as a complete built-in monitoring system.",
    faqs: [
      ["Are counters separated by remote server ID?", "No. The current stats are process-wide."],
      ["Does the dashboard include disk health and capacity?", "No. Use host-level monitoring for filesystem and process metrics."]
    ],
    related: ["/dashboard/", "/performance/", "/architecture/"]
  },
  {
    path: "/use-cases/",
    category: "Use Cases",
    title: "SSDiskDB Use Cases | Embedded Persistent Storage",
    description: "Evaluate SSDiskDB for embedded Node.js persistence, modest local caching, and application key-value needs while reviewing unsupported distributed use cases.",
    primary: "SSDiskDB use cases",
    secondary: ["embedded database use cases", "persistent Node.js cache", "local key-value storage"],
    longTail: ["when to use SSDiskDB", "use LevelDB as embedded Node.js storage"],
    intent: "Evaluate product fit",
    intro: "SSDiskDB fits applications that want embedded persistent key-value storage in a Node.js process, optional TTL, and a small set of data structures or network adapters. The suitability depends on data size, write patterns, and operational requirements.",
    how: "A service opens one LevelDB directory and uses the local SDK. For controlled remote calls, the same owning process can expose selected authenticated transports. Use TTL for expiring application records and the bounded cache only when measured workloads benefit.",
    limits: "Do not use the project as a drop-in Redis replacement, distributed cache, multi-node database, durable queue, analytics engine, or managed backup service. Replication, clustering, sharding, high availability, and backup/restore management are not implemented.",
    faqs: [
      ["Is SSDiskDB a good fit for every Redis use case?", "No. It may suit embedded persistence needs, but Redis compatibility, clustering, and distributed cache behavior are not provided."],
      ["Can I use it as an embedded store in a Node.js app?", "That is the primary use case: a local Node.js client owns and persists a LevelDB directory."]
    ],
    related: ["/use-cases/redis-alternative/", "/use-cases/caching/", "/features/persistent-storage/", "/sdks/nodejs/"]
  },
  {
    path: "/use-cases/redis-alternative/",
    category: "Use Cases",
    title: "SSDiskDB as a Redis Alternative | Compatibility Notes",
    description: "Compare SSDiskDB with Redis as a local persistent Node.js store, and review why its RESP2 subset and Redis-like APIs are not full compatibility.",
    primary: "Redis alternative for Node.js",
    secondary: ["SSDiskDB Redis alternative", "disk-based Redis alternative", "Redis-like LevelDB database"],
    longTail: ["is SSDiskDB a Redis replacement", "Redis alternative with embedded persistence"],
    intent: "Compare alternatives",
    intro: "SSDiskDB can be evaluated as an alternative when a Node.js application needs an embedded persistent store rather than an independently operated Redis server. It is not a drop-in Redis replacement.",
    how: "The local API borrows some Redis-inspired names, and an optional RESP2 listener accepts a limited command subset. SSDiskDB persists through LevelDB and has different return values, storage layout, data type semantics, and operational architecture.",
    example: `const db = await connect({ storagePath: "./data/local-store" });\nawait db.set("session:1", { userId: 7 }, { ttl: 30_000 });\nconsole.log(await db.get("session:1"));`,
    limits: "There is no Redis replication, Sentinel, cluster, ACL, Redis persistence-file import, full RESP command compatibility, or complete type/transaction parity. Validate every command and behavior needed by an existing application before migrating.",
    faqs: [
      ["Is SSDiskDB Redis-compatible?", "No. It is a LevelDB-backed alternative for selected local Node.js use cases, with limited Redis-inspired APIs and RESP2 commands."],
      ["Can I open a Redis RDB or AOF file with SSDiskDB?", "No. Migration requires logical export/import or a dedicated converter; Redis persistence files are not LevelDB databases."]
    ],
    related: ["/protocols/", "/resp/", "/architecture/", "/features/"]
  },
  {
    path: "/use-cases/caching/",
    category: "Use Cases",
    title: "Caching with SSDiskDB | Persistent Node.js Cache",
    description: "Build a modest persistent application cache with SSDiskDB values and TTL, optionally use its bounded process cache, and understand invalidation trade-offs.",
    primary: "SSDiskDB caching",
    secondary: ["persistent Node.js cache", "LevelDB API response cache", "cache values with TTL"],
    longTail: ["cache API responses with SSDiskDB", "use LevelDB as a Node.js cache"],
    intent: "Implement application caching",
    intro: "SSDiskDB can store application cache entries persistently and expire them with TTL. Its optional LRU cache is a separate process-local optimization in front of LevelDB; neither feature provides distributed cache coordination.",
    how: "Use a stable namespaced key, serialize the response value through `set`, and provide a TTL in milliseconds. Use application logic for cache invalidation when source data changes. Avoid caching sensitive responses without an explicit data-protection policy.",
    example: `async function cacheAside(db, key, loadFromSource) {\n  const cached = await db.get(key);\n  if (cached !== undefined) return cached;\n\n  const value = await loadFromSource();\n  await db.set(key, value, { ttl: 60_000 });\n  return value;\n}`,
    limits: "This example is application-level caching, not middleware or an HTTP response-cache product. There is no cross-process invalidation, stampede prevention, per-key locking contract for application logic, or cache-control policy integration.",
    faqs: [
      ["Can SSDiskDB cache API responses?", "Yes, an application can store response values under keys and set TTL; the project does not ship a dedicated HTTP caching middleware."],
      ["Is the LRU cache a shared cache?", "No. It is bounded and local to the process."]
    ],
    related: ["/features/ttl-expiration/", "/features/in-memory-cache/", "/guides/how-to-use-ssdiskdb-as-cache/", "/performance/"]
  },
  {
    path: "/guides/how-to-install-ssdiskdb/",
    category: "Guides",
    title: "How to Install SSDiskDB for Node.js",
    description: "Install SSDiskDB from npm, open a local LevelDB-backed directory, write and read a value, then close the client cleanly.",
    primary: "install SSDiskDB",
    secondary: ["SSDiskDB npm install", "Node.js LevelDB database setup", "install TypeScript key-value database"],
    longTail: ["how to install SSDiskDB with npm", "first SSDiskDB Node.js connection"],
    intent: "Installation tutorial",
    intro: "This guide installs the Node.js package and runs a minimal local database example. SSDiskDB opens an embedded LevelDB directory in the application process; the install does not start a hosted database service.",
    how: "Use a supported Node.js environment, install the package, select a stable data path, and ensure the client is closed during orderly application shutdown. Existing records remain in that directory when it is reopened.",
    example: `npm install @manojgowdain/ssdiskdb\n\nimport { connect } from "@manojgowdain/ssdiskdb";\n\nconst db = await connect({ storagePath: "./data/ssdiskdb" });\ntry {\n  await db.set("hello", { message: "world" });\n  console.log(await db.get("hello"));\n} finally {\n  await db.close();\n}`,
    limits: "The local path must be writable and owned by one process. If you need a separate service, explicitly start a supported listener and secure it; the default install is an embedded database, not a cloud endpoint.",
    faqs: [
      ["Which package manager can install it?", "The supported package entry points include npm and JSR; the guide above uses npm."],
      ["Where is data stored?", "In the directory passed as `storagePath`, or the library's configured default when no path is specified."]
    ],
    related: ["/sdks/nodejs/", "/features/leveldb-storage/", "/guides/how-to-run-ssdiskdb-with-docker/"]
  },
  {
    path: "/guides/how-to-set-ttl-in-ssdiskdb/",
    category: "Guides",
    title: "How to Set TTL in SSDiskDB | Expiration Guide",
    description: "Set a TTL in milliseconds, check remaining lifetime, update expiration, remove a TTL, and understand when SSDiskDB treats a key as expired.",
    primary: "how to set TTL in SSDiskDB",
    secondary: ["SSDiskDB key expiration", "set expiration in SSDiskDB", "Node.js database TTL"],
    longTail: ["check remaining TTL in SSDiskDB", "remove expiration with persist", "update a key TTL in Node.js"],
    intent: "How-to tutorial",
    intro: "Use the `ttl` option on `set` to create an expiring value. SSDiskDB measures durations in milliseconds and exposes helpers to inspect, update, and remove expiration.",
    how: "Set a finite TTL when writing the record. Later, `ttl(key)` returns remaining milliseconds, `expire(key, durationMs)` resets the duration, and `persist(key)` removes expiration. An expired value is treated as absent by reads.",
    example: `import { connect } from "@manojgowdain/ssdiskdb";\n\nconst db = await connect({ storagePath: "./data" });\ntry {\n  await db.set("session:abc", { userId: 42 }, { ttl: 60_000 });\n  console.log(await db.ttl("session:abc"));\n  await db.expire("session:abc", 120_000);\n  await db.persist("settings:theme");\n} finally {\n  await db.close();\n}`,
    limits: "The duration is milliseconds, not seconds. `ttl` returns `-1` for an existing key without expiry and `-2` for missing or expired data. Background cleanup is bounded; do not treat TTL as a precise job scheduler.",
    faqs: [
      ["How do I set a 5-minute TTL?", "Pass `ttl: 300_000` to `set`; TTL durations are in milliseconds."],
      ["How do I remove a TTL?", "Call `persist(key)` to remove the expiration from a live String key."]
    ],
    related: ["/features/ttl-expiration/", "/troubleshooting/ttl-not-working/", "/features/persistent-storage/", "/use-cases/caching/"]
  },
  {
    path: "/guides/how-to-use-pubsub/",
    category: "Guides",
    title: "How to Publish and Subscribe Messages in SSDiskDB",
    description: "Subscribe to a local SSDiskDB channel, publish a message, unsubscribe cleanly, and understand process-local delivery and persistence limits.",
    primary: "how to use Pub/Sub in SSDiskDB",
    secondary: ["publish message with Node.js", "subscribe to SSDiskDB messages", "local JavaScript messaging"],
    longTail: ["how to publish a message in SSDiskDB", "how to subscribe to a Node.js channel"],
    intent: "How-to tutorial",
    intro: "SSDiskDB's Pub/Sub API is a local in-process callback broker. It is useful for simple notifications between components that share one Node.js process, not for durable messaging between services.",
    how: "Register the callback with `subscribe` before calling `publish`. The subscription returns an object with `unsubscribe`; clean up subscriptions during component or client shutdown. Pattern subscriptions are also available locally.",
    example: `const subscription = await db.subscribe("orders", message => {\n  console.log("order event:", message);\n});\n\nconst receiverCount = await db.publish("orders", "created");\nconsole.log("listeners reached:", receiverCount);\nsubscription.unsubscribe();`,
    limits: "A message is not persisted, retried, replayed, or delivered across processes. Remote HTTP callbacks explicitly reject, and gRPC/RESP do not provide this local callback lifecycle. Use a dedicated broker when delivery guarantees are required.",
    faqs: [
      ["How do I receive a published message?", "Register a callback with `await db.subscribe(channel, callback)` before publishing."],
      ["Can I use Pub/Sub for background jobs?", "No. It has no durable queue, acknowledgment, retry, or multi-worker coordination."]
    ],
    related: ["/features/publish-subscribe/", "/features/streams/", "/protocols/"]
  },
  {
    path: "/guides/how-to-connect-ssdiskdb-using-grpc/",
    category: "Guides",
    title: "Connect to SSDiskDB Using gRPC",
    description: "Start the SSDiskDB gRPC listener, register a server identity, connect from Node.js with an API key, and add TLS before network exposure.",
    primary: "connect to SSDiskDB using gRPC",
    secondary: ["SSDiskDB gRPC connection guide", "Node.js gRPC database client", "gRPC API key authentication"],
    longTail: ["configure SSDiskDB gRPC client", "connect to a registered SSDiskDB gRPC server"],
    intent: "Connection tutorial",
    intro: "This walkthrough connects a Node.js application to an SSDiskDB gRPC listener. The remote identity and API key must be registered with the database-owning server before the handshake succeeds.",
    how: "Register an identity against the local data directory, start the gRPC service, then create a client using the exact server ID and key. Use TLS configuration on both ends when the connection crosses an untrusted network.",
    example: `# On the database host\nnpx ssdiskdb server add app-server --path ./data\nnpx ssdiskdb start --path ./data --grpc-port 8972\n\n// In the client application\nconst db = await connect({\n  grpcTarget: "db.example.com:8972",\n  apiKey: process.env.SSDISKDB_API_KEY,\n  serverId: "app-server",\n});`,
    limits: "This example omits TLS for brevity; do not expose plaintext gRPC publicly. Only methods in the protobuf contract are supported. The gRPC API is smaller than the local client and does not include Pub/Sub, Lists, Sets, JSON, or Streams.",
    faqs: [
      ["Why is the gRPC handshake denied?", "Check that the server ID and API key match a registration on the database-owning process."],
      ["Can all Node.js client methods be called over gRPC?", "No. Check the protobuf method list and use the local API for unsupported methods."]
    ],
    related: ["/grpc/", "/security/tls/", "/security/authentication/", "/troubleshooting/connection-refused/"]
  },
  {
    path: "/guides/how-to-use-http-api/",
    category: "Guides",
    title: "How to Call the SSDiskDB HTTP API",
    description: "Send an authenticated SSDiskDB HTTP RPC request with JSON arguments and server identity headers, then handle responses and errors safely.",
    primary: "how to use the SSDiskDB HTTP API",
    secondary: ["SSDiskDB HTTP RPC example", "API key database request", "Node.js HTTP database call"],
    longTail: ["call SSDiskDB /api/rpc", "send action and args to SSDiskDB"],
    intent: "HTTP API tutorial",
    intro: "SSDiskDB's HTTP data interface is a JSON RPC endpoint, not generic REST. Requests specify an allowlisted action and an array of method arguments.",
    how: "Send `POST /api/rpc` with JSON content type, `X-API-Key`, and `X-Server-Id` headers. The server validates the identity, applies namespace scoping to supported operations, and returns a JSON result or an HTTP error.",
    example: `const response = await fetch("https://db.example.com/api/rpc", {\n  method: "POST",\n  headers: {\n    "Content-Type": "application/json",\n    "X-API-Key": process.env.SSDISKDB_API_KEY,\n    "X-Server-Id": "orders-service",\n  },\n  body: JSON.stringify({ action: "get", args: ["order:42"] }),\n});\nif (!response.ok) throw new Error(await response.text());\nconst { result } = await response.json();`,
    limits: "Do not embed API keys in browser code. Use HTTPS or a protected private network. This endpoint is not a public unauthenticated REST API, and methods requiring callbacks or lifecycle state are not available.",
    faqs: [
      ["What JSON body does `/api/rpc` expect?", "An object with `action` and `args`, for example `{ action: \"get\", args: [\"key\"] }`."],
      ["Can a browser call this API directly?", "Only if the deployment deliberately configures secure CORS and credential handling; never expose a server API key in client-side code."]
    ],
    related: ["/rest-api/", "/security/authentication/", "/api/", "/grpc/"]
  },
  {
    path: "/guides/how-to-enable-tls/",
    category: "Guides",
    title: "How to Enable TLS for SSDiskDB",
    description: "Enable HTTPS for the dashboard or TLS for gRPC and RESP with protected certificate files, and understand listener-specific configuration and mTLS.",
    primary: "enable TLS in SSDiskDB",
    secondary: ["SSDiskDB HTTPS setup", "database TLS certificate configuration", "gRPC mutual TLS"],
    longTail: ["how to enable HTTPS in SSDiskDB", "configure SSL certificates for SSDiskDB"],
    intent: "Security configuration tutorial",
    intro: "TLS configuration depends on which SSDiskDB listener you use. This guide demonstrates dashboard HTTPS; gRPC and RESP expose their own TLS options and require matching client configuration where appropriate.",
    how: "Read a private key and certificate from protected files at runtime, then pass them to `startDashboard`. For gRPC use `privateKey` and `certChain` on the server and `grpcTls` on the client. Configure mutual TLS only when you can issue and validate client certificates.",
    example: `import { readFileSync } from "node:fs";\nimport { connect } from "@manojgowdain/ssdiskdb";\n\nconst db = await connect({ storagePath: "./data" });\nawait db.startDashboard(8971, {\n  key: readFileSync(process.env.SSDISKDB_TLS_KEY),\n  cert: readFileSync(process.env.SSDISKDB_TLS_CERT),\n});`,
    limits: "The dashboard does not automatically redirect HTTP to HTTPS or renew certificates. Keep private keys out of Git and logs. Authentication and TLS solve different problems; use API keys and dashboard roles as appropriate too.",
    faqs: [
      ["Does the CLI have a dashboard TLS flag?", "The CLI reference does not define a general dashboard TLS flag; use the programmatic API or a properly secured reverse proxy."],
      ["Does SSDiskDB encrypt stored values?", "No. Client-side value encryption was removed. TLS protects transport; use disk or volume encryption for stored data."]
    ],
    related: ["/security/tls/", "/security/authentication/", "/grpc/", "/resp/"]
  },
  {
    path: "/guides/how-to-run-ssdiskdb-with-docker/",
    category: "Guides",
    title: "Run SSDiskDB with Docker Compose",
    description: "Build SSDiskDB from its repository with Docker Compose, preserve its LevelDB data in a mounted volume, and check the dashboard endpoint.",
    primary: "run SSDiskDB with Docker",
    secondary: ["SSDiskDB Docker Compose", "persistent LevelDB Docker volume", "self-hosted Node.js database"],
    longTail: ["how to run SSDiskDB in Docker", "keep SSDiskDB data across container restarts"],
    intent: "Deployment tutorial",
    intro: "The repository includes Docker configuration that builds SSDiskDB locally. Docker Compose can run the application while keeping its LevelDB directory on a mounted data volume.",
    how: "Clone the repository, build and start the Compose service, then verify the health route. Confirm the configured data directory maps to persistent storage before relying on container recreation or host maintenance.",
    example: `git clone https://github.com/manojgowdain/ssdiskdb.git\ncd ssdiskdb\ndocker compose up -d --build\ncurl -fsS http://127.0.0.1:8971/health`,
    limits: "The published setup is repository-based and does not imply a managed Docker image or multi-node deployment. Protect dashboard and gRPC listeners, create the admin account before first use, and use TLS/network controls before making ports externally reachable.",
    faqs: [
      ["Does the Docker setup use SQLite?", "No. SSDiskDB uses LevelDB for persistent storage."],
      ["Will data survive a container rebuild?", "Only if the LevelDB path is mounted to persistent storage as configured by the Compose deployment."]
    ],
    related: ["/features/persistent-storage/", "/dashboard/", "/security/", "/architecture/"]
  },
  {
    path: "/guides/how-to-store-json/",
    category: "Guides",
    title: "How to Store JSON in SSDiskDB",
    description: "Write and read JSON-compatible values in SSDiskDB, use simple document paths with JSON methods, and avoid assuming RedisJSON compatibility.",
    primary: "store JSON in SSDiskDB",
    secondary: ["SSDiskDB JSON document example", "Node.js persistent JSON storage", "jsonset jsonget"],
    longTail: ["how to store a JSON document in LevelDB", "read a nested JSON path in SSDiskDB"],
    intent: "JSON storage tutorial",
    intro: "There are two useful JSON patterns in SSDiskDB: store an object with the ordinary String `set` API, or use `jsonset` and `jsonget` for whole documents and simple paths.",
    how: "Use String methods when the application reads and writes the complete value. Use JSON-family methods when simple dot-path access helps. Both approaches persist through the local LevelDB-backed client.",
    example: `await db.jsonset("user:42", {\n  profile: { name: "Mina", active: true },\n});\nconst active = await db.jsonget("user:42", "$.profile.active");`,
    limits: "JSON path support is intentionally simple and is not RedisJSON syntax, an indexing engine, or a schema validator. gRPC and RESP do not expose these methods; HTTP RPC and the local client do.",
    faqs: [
      ["Should I use `set` or `jsonset` for objects?", "Use `set` for whole-value reads/writes; use JSON methods when the supported simple path operations are useful."],
      ["Does SSDiskDB support RedisJSON?", "No. It has a smaller JSON API and does not claim module compatibility."]
    ],
    related: ["/features/json/", "/features/strings/", "/rest-api/"]
  },
  {
    path: "/guides/how-to-use-ssdiskdb-as-cache/",
    category: "Guides",
    title: "How to Cache API Responses with SSDiskDB",
    description: "Build a small persistent application cache with SSDiskDB, set expiration on entries, handle cache misses, and review invalidation limits.",
    primary: "cache API responses with SSDiskDB",
    secondary: ["Node.js persistent cache example", "cache API responses with TTL", "LevelDB cache"],
    longTail: ["cache API response in SSDiskDB", "implement a TTL cache in Node.js"],
    intent: "Caching tutorial",
    intro: "This guide shows an application-level cache-aside pattern. SSDiskDB persists cache entries to LevelDB and supports expiry; its optional in-memory LRU is a separate optimization.",
    how: "Read a stable cache key first. On a miss, fetch the source data, store the response with a TTL, and return it. Decide how to invalidate the entry when the underlying data changes.",
    example: `async function getFeaturedProducts(db) {\n  const key = "api-cache:featured-products";\n  const cached = await db.get(key);\n  if (cached !== undefined) return cached;\n\n  // fetchFeaturedProducts is your application's source request.\n  const products = await fetchFeaturedProducts();\n  await db.set(key, products, { ttl: 60_000 });\n  return products;\n}`,
    limits: "This is not a built-in HTTP middleware. It does not prevent stampedes, coordinate invalidation between processes, implement HTTP cache-control, or provide a shared distributed cache. Avoid caching secrets or user-specific responses under shared keys.",
    faqs: [
      ["How long is the example cache entry kept?", "The example sets a TTL of 60,000 milliseconds, or one minute."],
      ["Does SSDiskDB provide rate limiting?", "No. The example caches data; it does not implement a request-rate limiter."]
    ],
    related: ["/use-cases/caching/", "/features/ttl-expiration/", "/features/in-memory-cache/", "/performance/"]
  },
  {
    path: "/troubleshooting/ttl-not-working/",
    category: "Troubleshooting",
    title: "Troubleshoot TTL Not Working in SSDiskDB",
    description: "Check SSDiskDB TTL units, sentinel values, record writes, database paths, and lazy expiration behavior when an expiring key appears persistent.",
    primary: "SSDiskDB TTL not working",
    secondary: ["debug key expiration", "TTL milliseconds Node.js", "check SSDiskDB ttl result"],
    longTail: ["why did my SSDiskDB key not expire", "debug ttl expiration in LevelDB"],
    intent: "Troubleshooting",
    intro: "When a key seems not to expire, first check the duration unit and the actual `ttl()` return value. SSDiskDB TTL durations are milliseconds; a value intended as seconds can be much longer if passed without conversion.",
    how: "Confirm the same key and database path are used for write and read. Check `ttl(key)` while the record is live, verify the `ttl` option was passed to `set`, then inspect whether `-1` indicates a persistent key or `-2` indicates missing/expired data.",
    example: `await db.set("debug:session", "value", { ttl: 5_000 });\nconsole.log(await db.ttl("debug:session")); // remaining milliseconds\nawait new Promise(resolve => setTimeout(resolve, 5_100));\nconsole.log(await db.get("debug:session")); // undefined after expiry`,
    limits: "Physical deletion may happen in a bounded cleanup pass, but reads treat the key as expired at its deadline. TTL is not a callback or job scheduler; if observed data persists, verify the database path and inspect recent set/expire calls.",
    faqs: [
      ["Is TTL specified in seconds?", "No. SSDiskDB accepts TTL durations in milliseconds."],
      ["Why does `ttl()` return `-1`?", "The key exists but has no expiration; use the TTL option on write or call `expire`."]
    ],
    related: ["/guides/how-to-set-ttl-in-ssdiskdb/", "/features/ttl-expiration/", "/features/persistent-storage/"]
  },
  {
    path: "/troubleshooting/connection-refused/",
    category: "Troubleshooting",
    title: "Troubleshoot SSDiskDB Connection Refused",
    description: "Diagnose refused SSDiskDB HTTP or gRPC connections by checking listener startup, host and port, container mapping, credentials, and TLS configuration.",
    primary: "SSDiskDB connection refused",
    secondary: ["gRPC connection error", "HTTP database connection troubleshooting", "SSDiskDB listener port"],
    longTail: ["why can't my app connect to SSDiskDB", "debug refused gRPC connection"],
    intent: "Troubleshooting",
    intro: "A connection-refused error usually means the target host/port has no reachable listener. Authentication failures occur after a connection reaches the service and typically return a different error.",
    how: "Verify the process started the expected HTTP or gRPC listener, confirm the configured port and bind host, check container port mappings and firewall rules, then confirm the transport and TLS mode match the client configuration.",
    example: `# Confirm the local dashboard listener responds\ncurl -i http://127.0.0.1:8971/health\n\n# Start local dashboard and gRPC listeners\nnpx ssdiskdb start --path ./data --port 8971 --grpc-port 8972`,
    limits: "The CLI may bind listeners on all interfaces in its start path. Do not solve connectivity by opening a public port without adding appropriate TLS, API authentication, and network restrictions.",
    faqs: [
      ["What if the port is open but authentication fails?", "Check the registered server ID and API key; that is an authorization issue rather than a refused TCP connection."],
      ["What if HTTP works but gRPC fails?", "Check the gRPC target port, listener state, client/server TLS settings, and supported protocol configuration."]
    ],
    related: ["/grpc/", "/rest-api/", "/security/tls/", "/guides/how-to-connect-ssdiskdb-using-grpc/"]
  },
  {
    path: "/questions/what-is-ssdiskdb/",
    category: "Questions",
    title: "What Is SSDiskDB? A LevelDB Node.js Database",
    description: "SSDiskDB is an embedded LevelDB-backed key-value database for Node.js with TTL and selected network adapters; learn what it is and is not.",
    primary: "what is SSDiskDB",
    secondary: ["SSDiskDB database", "LevelDB database for Node.js", "persistent JavaScript key-value store"],
    longTail: ["is SSDiskDB a database server", "what engine does SSDiskDB use"],
    intent: "Direct product question",
    intro: "SSDiskDB is an embedded, LevelDB-backed key-value database library for Node.js. A local application opens a database directory and uses the JavaScript/TypeScript client; optional network interfaces can be started by the owning process.",
    how: "The client stores serialized records in LevelDB and provides String operations, selected collection APIs, TTL, batch and scan helpers, and optional cache. HTTP RPC, gRPC, and RESP adapters expose different subsets.",
    limits: "It is not SQL, not SQLite-based, not a managed service, and not a full Redis-compatible server. Replication, clustering, sharding, and built-in backup/restore management are not available.",
    faqs: [
      ["What engine does SSDiskDB use?", "LevelDB."],
      ["Is SSDiskDB a Redis replacement?", "Not a drop-in replacement. It can be evaluated for selected embedded Node.js use cases, with major compatibility and operational differences."]
    ],
    related: ["/features/leveldb-storage/", "/architecture/", "/use-cases/", "/guides/how-to-install-ssdiskdb/"]
  },
  {
    path: "/questions/is-ssdiskdb-a-redis-alternative/",
    category: "Questions",
    title: "Is SSDiskDB a Redis Alternative?",
    description: "SSDiskDB can be evaluated as an embedded persistent Node.js alternative for selected workloads, but it is not Redis-compatible or a drop-in replacement.",
    primary: "is SSDiskDB a Redis alternative",
    secondary: ["SSDiskDB vs Redis", "Redis alternative for Node.js", "Redis-compatible database"],
    longTail: ["can SSDiskDB replace Redis", "is SSDiskDB fully Redis compatible"],
    intent: "Direct comparison question",
    intro: "SSDiskDB may be an alternative for a Node.js application that specifically wants embedded LevelDB-backed persistence. It is not a Redis-compatible database or an automatic Redis replacement.",
    how: "The API includes Redis-inspired method names and an optional limited RESP2 listener, but it stores data in LevelDB inside one owning process. Method coverage, data types, return behavior, and operations differ from Redis.",
    limits: "Do not migrate based only on command names. Verify workload semantics and transport coverage. Redis clustering, replication, Sentinel, ACL, RDB/AOF loading, full RESP support, and complete command parity are absent.",
    faqs: [
      ["Can existing Redis clients connect?", "Some clients may use the implemented RESP2 subset, but the project does not claim full client compatibility."],
      ["Can SSDiskDB read Redis persistence files?", "No. Use a logical export/import or a dedicated converter."]
    ],
    related: ["/use-cases/redis-alternative/", "/resp/", "/protocols/", "/architecture/"]
  },
  {
    path: "/questions/does-ssdiskdb-support-ttl/",
    category: "Questions",
    title: "Does SSDiskDB Support TTL Expiration?",
    description: "Yes. SSDiskDB supports TTL in milliseconds, remaining-time checks, expiration updates, and persistence controls, with transport and cleanup caveats.",
    primary: "does SSDiskDB support TTL",
    secondary: ["SSDiskDB expiration support", "Node.js key TTL", "set key expiration"],
    longTail: ["how to set key expiration in SSDiskDB", "what does SSDiskDB ttl return"],
    intent: "Feature-support question",
    intro: "Yes. SSDiskDB supports TTL expiration for supported records. The common String API accepts a `ttl` option in milliseconds and provides `ttl`, `expire`, and `persist` helpers.",
    how: "Expiration metadata is recorded with the data and indexed for bounded cleanup. Reads treat a key whose deadline has passed as absent, even if a background pass has not yet removed the underlying storage record.",
    example: `await db.set("token:1", "secret", { ttl: 30_000 });\nconst msLeft = await db.ttl("token:1");`,
    limits: "TTL is a duration in milliseconds, not a precise job scheduler. Check support on the selected transport; not all local methods exist remotely.",
    faqs: [
      ["What is the TTL unit?", "Milliseconds."],
      ["Can expiration be removed?", "Yes, call `persist(key)` on a live String key."]
    ],
    related: ["/features/ttl-expiration/", "/guides/how-to-set-ttl-in-ssdiskdb/", "/troubleshooting/ttl-not-working/"]
  },
  {
    path: "/questions/does-ssdiskdb-support-https/",
    category: "Questions",
    title: "Does SSDiskDB Support HTTPS and TLS?",
    description: "Yes. The dashboard can serve HTTPS and gRPC or RESP can use TLS, but each listener needs separate certificate configuration and protection.",
    primary: "does SSDiskDB support HTTPS",
    secondary: ["SSDiskDB TLS support", "HTTPS database dashboard", "gRPC TLS configuration"],
    longTail: ["enable HTTPS for SSDiskDB dashboard", "does SSDiskDB support mutual TLS"],
    intent: "Transport security question",
    intro: "Yes. The dashboard API accepts TLS key and certificate configuration, and the gRPC and RESP listeners also have transport-specific TLS options. HTTPS/TLS is not enabled automatically by every startup path.",
    how: "Pass protected key and certificate material to the selected listener. gRPC client TLS uses its own `grpcTls` options; mutual TLS requires a trusted client CA and client credentials. A reverse proxy can terminate HTTPS if configured securely.",
    limits: "There is no automatic certificate issuance or renewal, nor an automatic redirect from HTTP to HTTPS. TLS protects a connection; it does not replace API-key authentication or dashboard authorization.",
    faqs: [
      ["Is HTTPS enabled by default?", "No. Configure the dashboard TLS options or a protected reverse proxy."],
      ["Does TLS encrypt stored LevelDB values?", "No. TLS protects data in transit. SSDiskDB no longer offers client-side value encryption; use disk or volume encryption for data at rest."]
    ],
    related: ["/security/tls/", "/guides/how-to-enable-tls/", "/security/authentication/"]
  },
  {
    path: "/questions/how-does-ssdiskdb-store-data/",
    category: "Questions",
    title: "How Does SSDiskDB Store Data?",
    description: "SSDiskDB writes encoded key-value records to a local LevelDB directory, with optional TTL indexes, caching, and single-process ownership.",
    primary: "how SSDiskDB stores data",
    secondary: ["SSDiskDB LevelDB storage", "Node.js persistent key-value records", "embedded database file format"],
    longTail: ["where SSDiskDB data is stored", "does SSDiskDB store data in SQLite"],
    intent: "Storage architecture question",
    intro: "SSDiskDB stores records in LevelDB, an embedded key-value engine. The configured database path identifies the local storage directory; it is not a SQLite database file or a Redis RDB/AOF directory.",
    how: "The client encodes records and storage-family keys. TTL records include expiration metadata and ordered index entries; optional cache entries remain in process memory. The application process should close the database cleanly and own its write directory.",
    limits: "The repository does not include a built-in backup/restore workflow or distributed replication. Do not let separate processes concurrently open the same write directory, and do not assume Redis persistence files can be opened as SSDiskDB data.",
    faqs: [
      ["Where is the data stored?", "In the LevelDB directory selected through the local connection options."],
      ["Is data stored only in RAM?", "No. LevelDB is the persistent store; the optional cache is bounded process-local memory."]
    ],
    related: ["/features/leveldb-storage/", "/features/persistent-storage/", "/architecture/"]
  },
  {
    path: "/questions/how-to-connect-ssdiskdb/",
    category: "Questions",
    title: "How Do I Connect to SSDiskDB?",
    description: "Connect locally with the Node.js SDK or remotely through configured HTTP RPC or gRPC credentials; choose the right setup for your application.",
    primary: "how to connect to SSDiskDB",
    secondary: ["SSDiskDB Node.js connection", "connect to LevelDB database", "remote SSDiskDB client"],
    longTail: ["connect SSDiskDB from TypeScript", "connect to SSDiskDB gRPC server"],
    intent: "Connection question",
    intro: "For an application in the same Node.js process, install the package and call `connect` with a local storage path. For a remote connection, start a supported listener and supply the required credentials and identity.",
    how: "Local clients open the LevelDB directory directly and must be its only process owner. HTTP RPC and gRPC clients connect to a server process using a registered API key and server ID; their method coverage differs.",
    example: `import { connect } from "@manojgowdain/ssdiskdb";\nconst db = await connect({ storagePath: "./data" });\ntry {\n  await db.set("hello", "world");\n} finally {\n  await db.close();\n}`,
    limits: "Do not open the same local LevelDB directory from multiple independent writers. Remote HTTP is SSDiskDB-specific RPC, and gRPC is limited to methods in its protobuf contract.",
    faqs: [
      ["Which connection should I use for a single Node.js app?", "Use a local client with a dedicated storage directory."],
      ["What do remote connections need?", "The listener must be running, and the client needs the registered API key and server ID."]
    ],
    related: ["/sdks/nodejs/", "/grpc/", "/rest-api/", "/security/authentication/"]
  },
  {
    path: "/guides/how-to-use-hashes/",
    category: "Guides",
    title: "How to Use Hashes in SSDiskDB",
    description: "Create field-oriented records with SSDiskDB hashes, set and retrieve individual fields, read a collection, and review supported transports and limits.",
    primary: "how to use hashes in SSDiskDB",
    secondary: ["SSDiskDB hset hget example", "Node.js hash field API", "persistent hash records"],
    longTail: ["store fields with hset in SSDiskDB", "read hash values with hgetall"],
    intent: "Data structure tutorial",
    intro: "Hash methods are useful when an application wants to address fields under a shared collection name. SSDiskDB stores these fields in its Hash family and exposes a promise-based API.",
    how: "Use `hset(name, field, value)` for an individual field, `hget` to read it, and `hgetall` when the whole field map is needed. Use `hmset` to write a record of field/value pairs.",
    example: `await db.hmset("profile:42", {\n  displayName: "Mina",\n  role: "editor",\n});\nconst role = await db.hget("profile:42", "role");\nconst profile = await db.hgetall("profile:42");`,
    limits: "Hash support is not full Redis parity. Methods are available locally and over HTTP RPC; gRPC exposes only basic get/set/delete. Confirm result and TTL semantics in the API reference.",
    faqs: [
      ["Can I store an object with `hset`?", "Each call stores one field value; use `hmset` for multiple fields or the String `set` API for a whole object."],
      ["Does gRPC support `hgetall`?", "No. The current gRPC contract exposes only basic Hash get, set, and delete calls."]
    ],
    related: ["/features/hashes/", "/rest-api/", "/grpc/", "/api/"]
  },
  {
    path: "/guides/",
    category: "Guides",
    title: "SSDiskDB Guides | Practical Node.js Tutorials",
    description: "Follow source-verified SSDiskDB tutorials for installation, TTL expiration, Pub/Sub, gRPC, HTTP RPC, TLS, Docker, JSON, and application caching.",
    primary: "SSDiskDB tutorials",
    secondary: ["SSDiskDB how-to guides", "Node.js database tutorials", "LevelDB examples"],
    longTail: ["how to use SSDiskDB in a Node.js application", "SSDiskDB code examples by feature"],
    intent: "Browse tutorials",
    intro: "These guides answer specific setup and development questions with code checked against SSDiskDB's public API. Each tutorial also calls out transport or persistence limits that affect the example.",
    how: "Start with installation for a local LevelDB-backed client. Then choose a focused guide for TTL, data structures, Pub/Sub, gRPC, HTTP RPC, TLS, Docker, or a cache-aside pattern. Use the API reference to verify transport coverage.",
    limits: "Examples document implemented behavior only. There are no tutorials for unsupported features such as backups, MCP, distributed queues, replication, or a full REST resource API.",
    faqs: [
      ["Are the tutorials generic Redis instructions?", "No. They are for SSDiskDB and note differences from Redis where relevant."],
      ["Where can I see exact supported methods?", "Use the API directory and the repository API reference."]
    ],
    related: ["/guides/how-to-install-ssdiskdb/", "/guides/how-to-set-ttl-in-ssdiskdb/", "/guides/how-to-use-pubsub/", "/guides/how-to-connect-ssdiskdb-using-grpc/", "/guides/how-to-enable-tls/", "/guides/how-to-use-ssdiskdb-as-cache/"]
  },
  {
    path: "/questions/",
    category: "Questions",
    title: "SSDiskDB Questions | Direct Technical Answers",
    description: "Get direct answers about SSDiskDB storage, LevelDB, TTL, HTTPS, Redis compatibility, installation, and local or remote connection choices.",
    primary: "SSDiskDB questions",
    secondary: ["SSDiskDB FAQ", "SSDiskDB technical questions", "LevelDB Node.js FAQ"],
    longTail: ["does SSDiskDB support a feature", "what is SSDiskDB used for"],
    intent: "Browse technical FAQs",
    intro: "This question directory provides direct yes/no or short-form answers first, then links to the implementation details and setup steps behind each answer.",
    how: "Use the feature-support questions to check TTL, HTTPS, storage architecture, and Redis compatibility. For hands-on steps, follow the linked guides; for exact method coverage, check the API and transport references.",
    limits: "Answers describe the source state represented by this documentation build. They do not promise Redis compatibility, production certification, or features absent from the implementation.",
    faqs: [
      ["Are unsupported features represented as available?", "No. The FAQ pages only say a feature is supported when the implementation supports it."],
      ["Where should I report an incorrect answer?", "Open an issue in the SSDiskDB source repository with the page URL and relevant implementation evidence."]
    ],
    related: ["/questions/what-is-ssdiskdb/", "/questions/is-ssdiskdb-a-redis-alternative/", "/questions/does-ssdiskdb-support-ttl/", "/questions/does-ssdiskdb-support-https/", "/questions/how-does-ssdiskdb-store-data/", "/questions/how-to-connect-ssdiskdb/"]
  },
  {
    path: "/troubleshooting/",
    category: "Troubleshooting",
    title: "SSDiskDB Troubleshooting | Connection and TTL Issues",
    description: "Diagnose common SSDiskDB setup problems by checking TTL units, listener ports, remote identity, database path, and transport-specific TLS settings.",
    primary: "SSDiskDB troubleshooting",
    secondary: ["SSDiskDB connection errors", "debug TTL expiration", "gRPC setup issues"],
    longTail: ["fix connection refused in SSDiskDB", "debug SSDiskDB keys that do not expire"],
    intent: "Find troubleshooting guidance",
    intro: "Start with the exact transport and error, then verify the database path, listener state, TTL unit, credentials, and TLS configuration. A connection error and an authorization denial usually occur at different stages.",
    how: "Use the TTL guide when a key lifetime looks wrong. For a refused network connection, confirm the listener host/port and network mapping. For an authenticated gRPC connection, also verify the registered identity and certificate trust.",
    limits: "This directory covers common setup-level issues. It is not a remote diagnostic service and does not provide production logs or an audit history.",
    faqs: [
      ["What should I check first for `ECONNREFUSED`?", "Confirm the target process is listening at the configured host and port and that the connection is routed to it."],
      ["What should I check if TTL returns `-1`?", "The record exists without expiration; verify the TTL option or call `expire`."]
    ],
    related: ["/troubleshooting/connection-refused/", "/troubleshooting/ttl-not-working/", "/grpc/", "/security/tls/"]
  },
  {
    path: "/developer-tools/",
    category: "Developer Tools",
    title: "SSDiskDB Developer Tools | CLI and Dashboard",
    description: "Use SSDiskDB's command-line interface, authenticated dashboard, and Node.js client tools for local development and controlled operations.",
    primary: "SSDiskDB developer tools",
    secondary: ["SSDiskDB CLI reference", "SSDiskDB dashboard", "Node.js database tooling"],
    longTail: ["manage SSDiskDB from the CLI", "inspect SSDiskDB data in a web dashboard"],
    intent: "Browse developer tools",
    intro: "SSDiskDB provides a CLI for startup and selected management/data operations, plus an authenticated browser dashboard for paginated data inspection and administrative workflows.",
    how: "Choose the CLI for repeatable terminal commands and remote method calls, or the dashboard for interactive key browsing and role-aware operations. Both connect to the process that owns the LevelDB storage.",
    limits: "Neither tool is a full observability console, backup manager, cluster controller, or editor for every advanced structure. Secure credentials and listeners before exposing administrative surfaces.",
    faqs: [
      ["Can the CLI manage clusters?", "No. SSDiskDB does not implement a cluster control plane."],
      ["Does the dashboard connect directly from the browser to LevelDB?", "No. Browser requests go through the dashboard HTTP server."]
    ],
    related: ["/cli/", "/dashboard/", "/sdks/nodejs/", "/security/"]
  },
];

module.exports = pages;
