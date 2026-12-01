# SSDiskDB SEO Keyword Map

Generated from the published static route catalog on 2026-12-01. One primary query is assigned to each canonical route; unsupported feature pages are intentionally omitted.

## /features/

- Page name: SSDiskDB Features | Persistent Node.js Storage
- Primary keyword: SSDiskDB features
- Secondary keywords: LevelDB database features; persistent Node.js key-value store; SSDiskDB TTL and cache
- Long-tail keywords: what features does SSDiskDB support; LevelDB-backed JavaScript database features
- Search intent: Feature discovery
- SEO title: SSDiskDB Features | Persistent Node.js Storage
- Meta description: Explore SSDiskDB's LevelDB storage, TTL, cache, data structures, transports, and management tools with verified examples and clear implementation limits.
- Related internal links: /features/leveldb-storage/, /features/ttl-expiration/, /protocols/, /architecture/
- Implementation status: Published; verified against repository source.

## /features/leveldb-storage/

- Page name: LevelDB Storage in SSDiskDB | Architecture
- Primary keyword: LevelDB storage in SSDiskDB
- Secondary keywords: LevelDB Node.js database; embedded key-value storage; disk-based JavaScript database
- Long-tail keywords: how SSDiskDB stores data in LevelDB; LevelDB storage directory for Node.js
- Search intent: Technical research
- SEO title: LevelDB Storage in SSDiskDB | Architecture
- Meta description: Learn how SSDiskDB stores records in LevelDB, owns a local database directory, encodes values, and handles indexes, TTL, persistence, and limits.
- Related internal links: /features/persistent-storage/, /architecture/, /features/ttl-expiration/, /guides/how-to-install-ssdiskdb/
- Implementation status: Published; verified against repository source.

## /features/persistent-storage/

- Page name: Persistent Storage for Node.js with SSDiskDB
- Primary keyword: persistent Node.js key-value storage
- Secondary keywords: disk-backed JavaScript database; embedded database persistence; LevelDB persistence
- Long-tail keywords: persist Node.js data across restarts; local persistent key-value database
- Search intent: Evaluate persistent local storage
- SEO title: Persistent Storage for Node.js with SSDiskDB
- Meta description: Keep JavaScript key-value records on disk across orderly restarts with SSDiskDB and LevelDB; learn setup, lifecycle, durability scope, and limits.
- Related internal links: /features/leveldb-storage/, /guides/how-to-run-ssdiskdb-with-docker/, /architecture/
- Implementation status: Published; verified against repository source.

## /features/in-memory-cache/

- Page name: SSDiskDB In-Memory Cache | Bounded LRU
- Primary keyword: SSDiskDB in-memory cache
- Secondary keywords: bounded LRU cache for LevelDB; Node.js database cache; persistent cache
- Long-tail keywords: enable SSDiskDB cache; cache LevelDB records in process memory
- Search intent: Configure and evaluate cache
- SEO title: SSDiskDB In-Memory Cache | Bounded LRU
- Meta description: Understand SSDiskDB's optional bounded process-local LRU cache, its invalidation and TTL behavior, configuration, and how it relates to LevelDB.
- Related internal links: /use-cases/caching/, /features/ttl-expiration/, /performance/, /architecture/
- Implementation status: Published; verified against repository source.

## /features/ttl-expiration/

- Page name: TTL and Key Expiration in SSDiskDB
- Primary keyword: SSDiskDB TTL
- Secondary keywords: Node.js key expiration; LevelDB TTL; expire key in SSDiskDB
- Long-tail keywords: how SSDiskDB expires keys; check remaining TTL in Node.js
- Search intent: Learn key expiration behavior
- SEO title: TTL and Key Expiration in SSDiskDB
- Meta description: Set time-to-live values, inspect remaining lifetime, update or remove expiration, and understand SSDiskDB's lazy reads and bounded cleanup worker.
- Related internal links: /guides/how-to-set-ttl-in-ssdiskdb/, /features/persistent-storage/, /use-cases/caching/
- Implementation status: Published; verified against repository source.

## /features/batch-operations/

- Page name: Batch Operations in SSDiskDB | LevelDB Writes
- Primary keyword: SSDiskDB batch operations
- Secondary keywords: LevelDB batch writes; Node.js bulk database operations; SSDiskDB mset mdelete
- Long-tail keywords: batch writes in SSDiskDB; bulk set and delete with LevelDB
- Search intent: Implement bulk updates
- SEO title: Batch Operations in SSDiskDB | LevelDB Writes
- Meta description: Group supported SSDiskDB set and delete operations into a LevelDB batch, reduce request overhead, and understand atomicity and transport limits.
- Related internal links: /api/, /grpc/, /architecture/, /guides/how-to-connect-ssdiskdb-using-grpc/
- Implementation status: Published; verified against repository source.

## /features/strings/

- Page name: String Key-Value API in SSDiskDB
- Primary keyword: SSDiskDB string API
- Secondary keywords: Node.js key-value database; JavaScript persistent key value; LevelDB string records
- Long-tail keywords: store JSON value in SSDiskDB; set and get a persistent Node.js key
- Search intent: Use the core key-value API
- SEO title: String Key-Value API in SSDiskDB
- Meta description: Store and retrieve JSON-compatible or binary values with SSDiskDB's String API, including updates, existence checks, TTL, scans, and batching.
- Related internal links: /features/ttl-expiration/, /features/batch-operations/, /api/
- Implementation status: Published; verified against repository source.

## /features/hashes/

- Page name: Hashes in SSDiskDB | Node.js Field Records
- Primary keyword: SSDiskDB hashes
- Secondary keywords: Node.js hash field storage; persistent JavaScript object fields; LevelDB hash API
- Long-tail keywords: how to use hset and hget in SSDiskDB; store hash fields in LevelDB
- Search intent: Implement field-oriented records
- SEO title: Hashes in SSDiskDB | Node.js Field Records
- Meta description: Use SSDiskDB hash methods to set, read, list, and delete named fields, with examples and details about HTTP, gRPC, storage, and limits.
- Related internal links: /guides/how-to-use-hashes/, /features/strings/, /grpc/, /rest-api/
- Implementation status: Published; verified against repository source.

## /features/lists/

- Page name: Lists in SSDiskDB | Push, Pop, and Range
- Primary keyword: SSDiskDB lists
- Secondary keywords: Node.js list data structure; persistent list storage; LevelDB list operations
- Long-tail keywords: use lpush and rpush with SSDiskDB; read list values with lrange
- Search intent: Use ordered collections
- SEO title: Lists in SSDiskDB | Push, Pop, and Range
- Meta description: Use SSDiskDB list operations for local queue-like collections, including left and right pushes, pops, range reads, indexing, and important limits.
- Related internal links: /features/sets/, /features/streams/, /protocols/
- Implementation status: Published; verified against repository source.

## /features/sets/

- Page name: Sets in SSDiskDB | Unique Collection Values
- Primary keyword: SSDiskDB sets
- Secondary keywords: Node.js set data structure; persistent unique members; LevelDB set API
- Long-tail keywords: how to add values with sadd in SSDiskDB; check set membership in Node.js
- Search intent: Store unique collection members
- SEO title: Sets in SSDiskDB | Unique Collection Values
- Meta description: Store unique serialized members with SSDiskDB Set methods, test membership, enumerate values, and understand collection and transport limitations.
- Related internal links: /features/lists/, /features/sorted-sets/, /rest-api/
- Implementation status: Published; verified against repository source.

## /features/sorted-sets/

- Page name: Sorted Sets in SSDiskDB | Scores and Ranks
- Primary keyword: SSDiskDB sorted sets
- Secondary keywords: Node.js score-ranked collection; LevelDB sorted-set API; persistent member scores
- Long-tail keywords: add a score with zset in SSDiskDB; get sorted-set rank in Node.js
- Search intent: Store and rank scored members
- SEO title: Sorted Sets in SSDiskDB | Scores and Ranks
- Meta description: Use SSDiskDB sorted-set methods to associate members with numeric scores, inspect order and rank, and understand storage and transport constraints.
- Related internal links: /features/sets/, /features/batch-operations/, /grpc/
- Implementation status: Published; verified against repository source.

## /features/bit-operations/

- Page name: Bit Operations and Bitfields in SSDiskDB
- Primary keyword: SSDiskDB bit operations
- Secondary keywords: Node.js bitmap storage; setbit getbit bitcount; JavaScript bitfield API
- Long-tail keywords: use setbit in SSDiskDB; read a bitfield offset with Node.js
- Search intent: Use bit-level operations
- SEO title: Bit Operations and Bitfields in SSDiskDB
- Meta description: Learn which bitmap and bitfield calls SSDiskDB implements, see Node.js examples, and review the differences from Redis bitfield semantics.
- Related internal links: /features/strings/, /api/, /protocols/
- Implementation status: Published; verified against repository source.

## /features/geospatial/

- Page name: Geospatial Methods in SSDiskDB
- Primary keyword: SSDiskDB geospatial API
- Secondary keywords: Node.js geospatial key-value storage; geoadd geodist geosearch; Haversine distance
- Long-tail keywords: calculate member distance with SSDiskDB; search coordinates by radius in Node.js
- Search intent: Use basic geospatial lookups
- SEO title: Geospatial Methods in SSDiskDB
- Meta description: Store longitude and latitude members and calculate distances or radius matches with SSDiskDB's geospatial methods and documented limits.
- Related internal links: /features/json/, /features/streams/, /api/
- Implementation status: Published; verified against repository source.

## /features/json/

- Page name: JSON Documents in SSDiskDB | Node.js API
- Primary keyword: SSDiskDB JSON API
- Secondary keywords: Node.js JSON document storage; persistent JSON key-value store; jsonset jsonget
- Long-tail keywords: how to store JSON in SSDiskDB; update a JSON path in Node.js database
- Search intent: Store and query JSON documents
- SEO title: JSON Documents in SSDiskDB | Node.js API
- Meta description: Store JSON-compatible documents and read or update simple paths with SSDiskDB's jsonset, jsonget, and jsondel methods, with examples.
- Related internal links: /guides/how-to-store-json/, /features/strings/, /rest-api/
- Implementation status: Published; verified against repository source.

## /features/streams/

- Page name: Streams in SSDiskDB | Append and Read Entries
- Primary keyword: SSDiskDB streams
- Secondary keywords: Node.js append-only event records; xadd xrange xread; persistent stream API
- Long-tail keywords: append an event with xadd in SSDiskDB; read stream entries with xrange
- Search intent: Store and query event entries
- SEO title: Streams in SSDiskDB | Append and Read Entries
- Meta description: Append records and read ranges with SSDiskDB stream methods, with Node.js examples and clear limits around consumer groups and persistence costs.
- Related internal links: /features/publish-subscribe/, /features/lists/, /architecture/
- Implementation status: Published; verified against repository source.

## /features/publish-subscribe/

- Page name: Local Pub/Sub Messaging in SSDiskDB
- Primary keyword: SSDiskDB Pub/Sub
- Secondary keywords: in-process Node.js publish subscribe; local event messaging; JavaScript Pub/Sub API
- Long-tail keywords: publish and subscribe to SSDiskDB messages; local Node.js Pub/Sub example
- Search intent: Evaluate local event messaging
- SEO title: Local Pub/Sub Messaging in SSDiskDB
- Meta description: Publish messages to local SSDiskDB subscribers with the in-process broker, learn the API lifecycle, and understand why it is not a message queue.
- Related internal links: /guides/how-to-use-pubsub/, /features/streams/, /use-cases/
- Implementation status: Published; verified against repository source.

## /protocols/

- Page name: SSDiskDB Protocols | HTTP RPC, gRPC, and RESP
- Primary keyword: SSDiskDB protocols
- Secondary keywords: SSDiskDB gRPC API; SSDiskDB HTTP RPC; SSDiskDB RESP2 listener
- Long-tail keywords: which protocols does SSDiskDB support; connect to SSDiskDB over gRPC or HTTP
- Search intent: Compare network interfaces
- SEO title: SSDiskDB Protocols | HTTP RPC, gRPC, and RESP
- Meta description: Compare SSDiskDB's HTTP RPC, gRPC, and limited RESP2 surfaces, including authentication, supported method differences, TLS options, and limitations.
- Related internal links: /grpc/, /rest-api/, /resp/, /security/tls/
- Implementation status: Published; verified against repository source.

## /api/

- Page name: SSDiskDB API Reference | Node.js and Remote Calls
- Primary keyword: SSDiskDB API
- Secondary keywords: Node.js database API; SSDiskDB HTTP API; SSDiskDB gRPC methods
- Long-tail keywords: SSDiskDB API methods by transport; use SSDiskDB from a Node.js application
- Search intent: Find API methods
- SEO title: SSDiskDB API Reference | Node.js and Remote Calls
- Meta description: Find SSDiskDB's local Node.js API and compare remote HTTP RPC and gRPC coverage, with examples and links to supported methods and transports.
- Related internal links: /sdks/nodejs/, /rest-api/, /grpc/, /features/
- Implementation status: Published; verified against repository source.

## /grpc/

- Page name: SSDiskDB gRPC API | Methods, Auth, and TLS
- Primary keyword: SSDiskDB gRPC
- Secondary keywords: Node.js gRPC database; SSDiskDB protobuf API; gRPC database authentication
- Long-tail keywords: connect to SSDiskDB using gRPC; SSDiskDB gRPC client TLS setup
- Search intent: Integrate with the gRPC transport
- SEO title: SSDiskDB gRPC API | Methods, Auth, and TLS
- Meta description: Connect to SSDiskDB over authenticated gRPC, review its protobuf method coverage, configure TLS or mTLS, and understand transport limitations.
- Related internal links: /guides/how-to-connect-ssdiskdb-using-grpc/, /protocols/, /security/tls/, /api/
- Implementation status: Published; verified against repository source.

## /rest-api/

- Page name: SSDiskDB HTTP API | Authenticated JSON RPC
- Primary keyword: SSDiskDB HTTP API
- Secondary keywords: SSDiskDB REST API alternative; HTTP JSON RPC database; Node.js database HTTP endpoint
- Long-tail keywords: call SSDiskDB over HTTP; SSDiskDB HTTP API authentication headers
- Search intent: Call the HTTP interface
- SEO title: SSDiskDB HTTP API | Authenticated JSON RPC
- Meta description: Use SSDiskDB's HTTP JSON RPC carefully: learn its request shape, API-key headers, namespaced calls, supported methods, and why it is not REST.
- Related internal links: /guides/how-to-use-http-api/, /security/authentication/, /grpc/, /protocols/
- Implementation status: Published; verified against repository source.

## /resp/

- Page name: SSDiskDB RESP2 Listener | Supported Commands
- Primary keyword: SSDiskDB RESP2
- Secondary keywords: RESP2 server for Node.js; Redis protocol subset; SSDiskDB RESP listener
- Long-tail keywords: connect a RESP2 client to SSDiskDB; configure SSDiskDB RESP TLS and password
- Search intent: Evaluate RESP client compatibility
- SEO title: SSDiskDB RESP2 Listener | Supported Commands
- Meta description: Learn how to enable SSDiskDB's optional limited RESP2 listener, which command families it accepts, and the authentication and TLS rules.
- Related internal links: /protocols/, /security/tls/, /use-cases/redis-alternative/, /architecture/
- Implementation status: Published; verified against repository source.

## /security/

- Page name: SSDiskDB Security | Authentication and Transport
- Primary keyword: SSDiskDB security
- Secondary keywords: database API authentication; LevelDB TLS configuration; SSDiskDB access control
- Long-tail keywords: secure an SSDiskDB server; SSDiskDB authentication and TLS options
- Search intent: Assess deployment security
- SEO title: SSDiskDB Security | Authentication and Transport
- Meta description: Review SSDiskDB's API-key identity checks, dashboard roles, TLS options, application encryption, and known security limitations before deployment.
- Related internal links: /security/tls/, /security/authentication/, /grpc/, /rest-api/
- Implementation status: Published; verified against repository source.

## /security/tls/

- Page name: SSDiskDB TLS and HTTPS Configuration
- Primary keyword: SSDiskDB TLS
- Secondary keywords: HTTPS for SSDiskDB dashboard; gRPC TLS database; RESP TLS certificate
- Long-tail keywords: enable HTTPS in SSDiskDB; configure mutual TLS for SSDiskDB gRPC
- Search intent: Configure encrypted transports
- SEO title: SSDiskDB TLS and HTTPS Configuration
- Meta description: Configure TLS for SSDiskDB dashboard HTTPS, gRPC, or RESP listeners, including certificate inputs, optional mTLS, and transport-specific caveats.
- Related internal links: /guides/how-to-enable-tls/, /grpc/, /resp/, /security/
- Implementation status: Published; verified against repository source.

## /security/authentication/

- Page name: SSDiskDB Authentication and Access Control
- Primary keyword: SSDiskDB authentication
- Secondary keywords: database API key access control; dashboard role-based access; server identity authorization
- Long-tail keywords: configure SSDiskDB API authentication; restrict remote database access by server ID
- Search intent: Configure authentication
- SEO title: SSDiskDB Authentication and Access Control
- Meta description: Understand SSDiskDB dashboard roles and remote API-key/server-ID checks, how namespaces are selected, and which access-control features are absent.
- Related internal links: /security/tls/, /rest-api/, /grpc/, /dashboard/
- Implementation status: Published; verified against repository source.

## /cli/

- Page name: SSDiskDB CLI Reference | Local and Remote Commands
- Primary keyword: SSDiskDB CLI
- Secondary keywords: Node.js database CLI; ssdiskdb db call; SSDiskDB server management
- Long-tail keywords: how to start SSDiskDB from the command line; call an SSDiskDB API method from CLI
- Search intent: Operate SSDiskDB from the terminal
- SEO title: SSDiskDB CLI Reference | Local and Remote Commands
- Meta description: Install and use the SSDiskDB CLI to start services, manage credentials and identities, inspect TTL, and invoke allowlisted data methods.
- Related internal links: /guides/how-to-install-ssdiskdb/, /dashboard/, /api/, /protocols/
- Implementation status: Published; verified against repository source.

## /dashboard/

- Page name: SSDiskDB Dashboard | Key Explorer and Operations
- Primary keyword: SSDiskDB dashboard
- Secondary keywords: Node.js database web dashboard; SSDiskDB key explorer; database operations UI
- Long-tail keywords: open the SSDiskDB dashboard; inspect LevelDB keys in SSDiskDB
- Search intent: Use the web dashboard
- SEO title: SSDiskDB Dashboard | Key Explorer and Operations
- Meta description: Explore SSDiskDB's authenticated dashboard, paginated key browser, role-aware data operations, server management, and metrics limitations.
- Related internal links: /cli/, /security/, /features/, /monitoring/
- Implementation status: Published; verified against repository source.

## /sdks/

- Page name: SSDiskDB SDKs | JavaScript and TypeScript
- Primary keyword: SSDiskDB SDKs
- Secondary keywords: SSDiskDB Node.js client; JavaScript LevelDB SDK; TypeScript database package
- Long-tail keywords: which language SDKs does SSDiskDB support; install SSDiskDB JavaScript client
- Search intent: Choose an SDK
- SEO title: SSDiskDB SDKs | JavaScript and TypeScript
- Meta description: Find supported SSDiskDB client packages for Node.js, JavaScript, and TypeScript, plus transport notes and integrations the project does not ship.
- Related internal links: /sdks/nodejs/, /api/, /grpc/, /guides/how-to-install-ssdiskdb/
- Implementation status: Published; verified against repository source.

## /sdks/nodejs/

- Page name: SSDiskDB Node.js SDK | Install and Connect
- Primary keyword: SSDiskDB Node.js SDK
- Secondary keywords: JavaScript key-value database package; TypeScript LevelDB client; Node.js persistent storage
- Long-tail keywords: connect SSDiskDB from Node.js; install the SSDiskDB TypeScript client
- Search intent: Install and use the Node.js client
- SEO title: SSDiskDB Node.js SDK | Install and Connect
- Meta description: Install the SSDiskDB Node.js package, open a LevelDB-backed local client, use its typed API, and learn the differences among remote transports.
- Related internal links: /sdks/, /api/, /architecture/, /guides/how-to-install-ssdiskdb/
- Implementation status: Published; verified against repository source.

## /architecture/

- Page name: SSDiskDB Architecture | Embedded LevelDB Design
- Primary keyword: SSDiskDB architecture
- Secondary keywords: LevelDB embedded database architecture; Node.js storage engine design; SSDiskDB record encoding
- Long-tail keywords: how SSDiskDB is architected; single-process LevelDB ownership in Node.js
- Search intent: Understand implementation architecture
- SEO title: SSDiskDB Architecture | Embedded LevelDB Design
- Meta description: Understand SSDiskDB's LevelDB core, record encoding, TTL index, optional cache, local broker, and single-process ownership model.
- Related internal links: /features/leveldb-storage/, /features/persistent-storage/, /protocols/, /performance/
- Implementation status: Published; verified against repository source.

## /performance/

- Page name: SSDiskDB Performance | Benchmarking and Trade-offs
- Primary keyword: SSDiskDB performance
- Secondary keywords: LevelDB Node.js benchmark; persistent database latency; SSDiskDB performance testing
- Long-tail keywords: benchmark SSDiskDB for my workload; measure LevelDB cache hit rate and latency
- Search intent: Evaluate performance
- SEO title: SSDiskDB Performance | Benchmarking and Trade-offs
- Meta description: Evaluate SSDiskDB with workload-specific benchmarks and understand cache, serialization, LevelDB, transport, and write-amplification trade-offs.
- Related internal links: /features/in-memory-cache/, /architecture/, /monitoring/, /use-cases/caching/
- Implementation status: Published; verified against repository source.

## /monitoring/

- Page name: SSDiskDB Monitoring | Available Runtime Statistics
- Primary keyword: SSDiskDB monitoring
- Secondary keywords: database runtime statistics; SSDiskDB health endpoint; Node.js LevelDB monitoring
- Long-tail keywords: monitor SSDiskDB reads and writes; which metrics does SSDiskDB expose
- Search intent: Monitor a running service
- SEO title: SSDiskDB Monitoring | Available Runtime Statistics
- Meta description: Inspect SSDiskDB's health endpoint and process-wide counters, learn what the dashboard reports, and identify monitoring and metrics features not implemented.
- Related internal links: /dashboard/, /performance/, /architecture/
- Implementation status: Published; verified against repository source.

## /use-cases/

- Page name: SSDiskDB Use Cases | Embedded Persistent Storage
- Primary keyword: SSDiskDB use cases
- Secondary keywords: embedded database use cases; persistent Node.js cache; local key-value storage
- Long-tail keywords: when to use SSDiskDB; use LevelDB as embedded Node.js storage
- Search intent: Evaluate product fit
- SEO title: SSDiskDB Use Cases | Embedded Persistent Storage
- Meta description: Evaluate SSDiskDB for embedded Node.js persistence, modest local caching, and application key-value needs while reviewing unsupported distributed use cases.
- Related internal links: /use-cases/redis-alternative/, /use-cases/caching/, /features/persistent-storage/, /sdks/nodejs/
- Implementation status: Published; verified against repository source.

## /use-cases/redis-alternative/

- Page name: SSDiskDB as a Redis Alternative | Compatibility Notes
- Primary keyword: Redis alternative for Node.js
- Secondary keywords: SSDiskDB Redis alternative; disk-based Redis alternative; Redis-like LevelDB database
- Long-tail keywords: is SSDiskDB a Redis replacement; Redis alternative with embedded persistence
- Search intent: Compare alternatives
- SEO title: SSDiskDB as a Redis Alternative | Compatibility Notes
- Meta description: Compare SSDiskDB with Redis as a local persistent Node.js store, and review why its RESP2 subset and Redis-like APIs are not full compatibility.
- Related internal links: /protocols/, /resp/, /architecture/, /features/
- Implementation status: Published; verified against repository source.

## /use-cases/caching/

- Page name: Caching with SSDiskDB | Persistent Node.js Cache
- Primary keyword: SSDiskDB caching
- Secondary keywords: persistent Node.js cache; LevelDB API response cache; cache values with TTL
- Long-tail keywords: cache API responses with SSDiskDB; use LevelDB as a Node.js cache
- Search intent: Implement application caching
- SEO title: Caching with SSDiskDB | Persistent Node.js Cache
- Meta description: Build a modest persistent application cache with SSDiskDB values and TTL, optionally use its bounded process cache, and understand invalidation trade-offs.
- Related internal links: /features/ttl-expiration/, /features/in-memory-cache/, /guides/how-to-use-ssdiskdb-as-cache/, /performance/
- Implementation status: Published; verified against repository source.

## /guides/how-to-install-ssdiskdb/

- Page name: How to Install SSDiskDB for Node.js
- Primary keyword: install SSDiskDB
- Secondary keywords: SSDiskDB npm install; Node.js LevelDB database setup; install TypeScript key-value database
- Long-tail keywords: how to install SSDiskDB with npm; first SSDiskDB Node.js connection
- Search intent: Installation tutorial
- SEO title: How to Install SSDiskDB for Node.js
- Meta description: Install SSDiskDB from npm, open a local LevelDB-backed directory, write and read a value, then close the client cleanly.
- Related internal links: /sdks/nodejs/, /features/leveldb-storage/, /guides/how-to-run-ssdiskdb-with-docker/
- Implementation status: Published; verified against repository source.

## /guides/how-to-set-ttl-in-ssdiskdb/

- Page name: How to Set TTL in SSDiskDB | Expiration Guide
- Primary keyword: how to set TTL in SSDiskDB
- Secondary keywords: SSDiskDB key expiration; set expiration in SSDiskDB; Node.js database TTL
- Long-tail keywords: check remaining TTL in SSDiskDB; remove expiration with persist; update a key TTL in Node.js
- Search intent: How-to tutorial
- SEO title: How to Set TTL in SSDiskDB | Expiration Guide
- Meta description: Set a TTL in milliseconds, check remaining lifetime, update expiration, remove a TTL, and understand when SSDiskDB treats a key as expired.
- Related internal links: /features/ttl-expiration/, /troubleshooting/ttl-not-working/, /features/persistent-storage/, /use-cases/caching/
- Implementation status: Published; verified against repository source.

## /guides/how-to-use-pubsub/

- Page name: How to Publish and Subscribe Messages in SSDiskDB
- Primary keyword: how to use Pub/Sub in SSDiskDB
- Secondary keywords: publish message with Node.js; subscribe to SSDiskDB messages; local JavaScript messaging
- Long-tail keywords: how to publish a message in SSDiskDB; how to subscribe to a Node.js channel
- Search intent: How-to tutorial
- SEO title: How to Publish and Subscribe Messages in SSDiskDB
- Meta description: Subscribe to a local SSDiskDB channel, publish a message, unsubscribe cleanly, and understand process-local delivery and persistence limits.
- Related internal links: /features/publish-subscribe/, /features/streams/, /protocols/
- Implementation status: Published; verified against repository source.

## /guides/how-to-connect-ssdiskdb-using-grpc/

- Page name: Connect to SSDiskDB Using gRPC
- Primary keyword: connect to SSDiskDB using gRPC
- Secondary keywords: SSDiskDB gRPC connection guide; Node.js gRPC database client; gRPC API key authentication
- Long-tail keywords: configure SSDiskDB gRPC client; connect to a registered SSDiskDB gRPC server
- Search intent: Connection tutorial
- SEO title: Connect to SSDiskDB Using gRPC
- Meta description: Start the SSDiskDB gRPC listener, register a server identity, connect from Node.js with an API key, and add TLS before network exposure.
- Related internal links: /grpc/, /security/tls/, /security/authentication/, /troubleshooting/connection-refused/
- Implementation status: Published; verified against repository source.

## /guides/how-to-use-http-api/

- Page name: How to Call the SSDiskDB HTTP API
- Primary keyword: how to use the SSDiskDB HTTP API
- Secondary keywords: SSDiskDB HTTP RPC example; API key database request; Node.js HTTP database call
- Long-tail keywords: call SSDiskDB /api/rpc; send action and args to SSDiskDB
- Search intent: HTTP API tutorial
- SEO title: How to Call the SSDiskDB HTTP API
- Meta description: Send an authenticated SSDiskDB HTTP RPC request with JSON arguments and server identity headers, then handle responses and errors safely.
- Related internal links: /rest-api/, /security/authentication/, /api/, /grpc/
- Implementation status: Published; verified against repository source.

## /guides/how-to-enable-tls/

- Page name: How to Enable TLS for SSDiskDB
- Primary keyword: enable TLS in SSDiskDB
- Secondary keywords: SSDiskDB HTTPS setup; database TLS certificate configuration; gRPC mutual TLS
- Long-tail keywords: how to enable HTTPS in SSDiskDB; configure SSL certificates for SSDiskDB
- Search intent: Security configuration tutorial
- SEO title: How to Enable TLS for SSDiskDB
- Meta description: Enable HTTPS for the dashboard or TLS for gRPC and RESP with protected certificate files, and understand listener-specific configuration and mTLS.
- Related internal links: /security/tls/, /security/authentication/, /grpc/, /resp/
- Implementation status: Published; verified against repository source.

## /guides/how-to-run-ssdiskdb-with-docker/

- Page name: Run SSDiskDB with Docker Compose
- Primary keyword: run SSDiskDB with Docker
- Secondary keywords: SSDiskDB Docker Compose; persistent LevelDB Docker volume; self-hosted Node.js database
- Long-tail keywords: how to run SSDiskDB in Docker; keep SSDiskDB data across container restarts
- Search intent: Deployment tutorial
- SEO title: Run SSDiskDB with Docker Compose
- Meta description: Build SSDiskDB from its repository with Docker Compose, preserve its LevelDB data in a mounted volume, and check the dashboard endpoint.
- Related internal links: /features/persistent-storage/, /dashboard/, /security/, /architecture/
- Implementation status: Published; verified against repository source.

## /guides/how-to-store-json/

- Page name: How to Store JSON in SSDiskDB
- Primary keyword: store JSON in SSDiskDB
- Secondary keywords: SSDiskDB JSON document example; Node.js persistent JSON storage; jsonset jsonget
- Long-tail keywords: how to store a JSON document in LevelDB; read a nested JSON path in SSDiskDB
- Search intent: JSON storage tutorial
- SEO title: How to Store JSON in SSDiskDB
- Meta description: Write and read JSON-compatible values in SSDiskDB, use simple document paths with JSON methods, and avoid assuming RedisJSON compatibility.
- Related internal links: /features/json/, /features/strings/, /rest-api/
- Implementation status: Published; verified against repository source.

## /guides/how-to-use-ssdiskdb-as-cache/

- Page name: How to Cache API Responses with SSDiskDB
- Primary keyword: cache API responses with SSDiskDB
- Secondary keywords: Node.js persistent cache example; cache API responses with TTL; LevelDB cache
- Long-tail keywords: cache API response in SSDiskDB; implement a TTL cache in Node.js
- Search intent: Caching tutorial
- SEO title: How to Cache API Responses with SSDiskDB
- Meta description: Build a small persistent application cache with SSDiskDB, set expiration on entries, handle cache misses, and review invalidation limits.
- Related internal links: /use-cases/caching/, /features/ttl-expiration/, /features/in-memory-cache/, /performance/
- Implementation status: Published; verified against repository source.

## /troubleshooting/ttl-not-working/

- Page name: Troubleshoot TTL Not Working in SSDiskDB
- Primary keyword: SSDiskDB TTL not working
- Secondary keywords: debug key expiration; TTL milliseconds Node.js; check SSDiskDB ttl result
- Long-tail keywords: why did my SSDiskDB key not expire; debug ttl expiration in LevelDB
- Search intent: Troubleshooting
- SEO title: Troubleshoot TTL Not Working in SSDiskDB
- Meta description: Check SSDiskDB TTL units, sentinel values, record writes, database paths, and lazy expiration behavior when an expiring key appears persistent.
- Related internal links: /guides/how-to-set-ttl-in-ssdiskdb/, /features/ttl-expiration/, /features/persistent-storage/
- Implementation status: Published; verified against repository source.

## /troubleshooting/connection-refused/

- Page name: Troubleshoot SSDiskDB Connection Refused
- Primary keyword: SSDiskDB connection refused
- Secondary keywords: gRPC connection error; HTTP database connection troubleshooting; SSDiskDB listener port
- Long-tail keywords: why can't my app connect to SSDiskDB; debug refused gRPC connection
- Search intent: Troubleshooting
- SEO title: Troubleshoot SSDiskDB Connection Refused
- Meta description: Diagnose refused SSDiskDB HTTP or gRPC connections by checking listener startup, host and port, container mapping, credentials, and TLS configuration.
- Related internal links: /grpc/, /rest-api/, /security/tls/, /guides/how-to-connect-ssdiskdb-using-grpc/
- Implementation status: Published; verified against repository source.

## /questions/what-is-ssdiskdb/

- Page name: What Is SSDiskDB? A LevelDB Node.js Database
- Primary keyword: what is SSDiskDB
- Secondary keywords: SSDiskDB database; LevelDB database for Node.js; persistent JavaScript key-value store
- Long-tail keywords: is SSDiskDB a database server; what engine does SSDiskDB use
- Search intent: Direct product question
- SEO title: What Is SSDiskDB? A LevelDB Node.js Database
- Meta description: SSDiskDB is an embedded LevelDB-backed key-value database for Node.js with TTL and selected network adapters; learn what it is and is not.
- Related internal links: /features/leveldb-storage/, /architecture/, /use-cases/, /guides/how-to-install-ssdiskdb/
- Implementation status: Published; verified against repository source.

## /questions/is-ssdiskdb-a-redis-alternative/

- Page name: Is SSDiskDB a Redis Alternative?
- Primary keyword: is SSDiskDB a Redis alternative
- Secondary keywords: SSDiskDB vs Redis; Redis alternative for Node.js; Redis-compatible database
- Long-tail keywords: can SSDiskDB replace Redis; is SSDiskDB fully Redis compatible
- Search intent: Direct comparison question
- SEO title: Is SSDiskDB a Redis Alternative?
- Meta description: SSDiskDB can be evaluated as an embedded persistent Node.js alternative for selected workloads, but it is not Redis-compatible or a drop-in replacement.
- Related internal links: /use-cases/redis-alternative/, /resp/, /protocols/, /architecture/
- Implementation status: Published; verified against repository source.

## /questions/does-ssdiskdb-support-ttl/

- Page name: Does SSDiskDB Support TTL Expiration?
- Primary keyword: does SSDiskDB support TTL
- Secondary keywords: SSDiskDB expiration support; Node.js key TTL; set key expiration
- Long-tail keywords: how to set key expiration in SSDiskDB; what does SSDiskDB ttl return
- Search intent: Feature-support question
- SEO title: Does SSDiskDB Support TTL Expiration?
- Meta description: Yes. SSDiskDB supports TTL in milliseconds, remaining-time checks, expiration updates, and persistence controls, with transport and cleanup caveats.
- Related internal links: /features/ttl-expiration/, /guides/how-to-set-ttl-in-ssdiskdb/, /troubleshooting/ttl-not-working/
- Implementation status: Published; verified against repository source.

## /questions/does-ssdiskdb-support-https/

- Page name: Does SSDiskDB Support HTTPS and TLS?
- Primary keyword: does SSDiskDB support HTTPS
- Secondary keywords: SSDiskDB TLS support; HTTPS database dashboard; gRPC TLS configuration
- Long-tail keywords: enable HTTPS for SSDiskDB dashboard; does SSDiskDB support mutual TLS
- Search intent: Transport security question
- SEO title: Does SSDiskDB Support HTTPS and TLS?
- Meta description: Yes. The dashboard can serve HTTPS and gRPC or RESP can use TLS, but each listener needs separate certificate configuration and protection.
- Related internal links: /security/tls/, /guides/how-to-enable-tls/, /security/authentication/
- Implementation status: Published; verified against repository source.

## /questions/how-does-ssdiskdb-store-data/

- Page name: How Does SSDiskDB Store Data?
- Primary keyword: how SSDiskDB stores data
- Secondary keywords: SSDiskDB LevelDB storage; Node.js persistent key-value records; embedded database file format
- Long-tail keywords: where SSDiskDB data is stored; does SSDiskDB store data in SQLite
- Search intent: Storage architecture question
- SEO title: How Does SSDiskDB Store Data?
- Meta description: SSDiskDB writes encoded key-value records to a local LevelDB directory, with optional TTL indexes, caching, encryption, and single-process ownership.
- Related internal links: /features/leveldb-storage/, /features/persistent-storage/, /architecture/
- Implementation status: Published; verified against repository source.

## /questions/how-to-connect-ssdiskdb/

- Page name: How Do I Connect to SSDiskDB?
- Primary keyword: how to connect to SSDiskDB
- Secondary keywords: SSDiskDB Node.js connection; connect to LevelDB database; remote SSDiskDB client
- Long-tail keywords: connect SSDiskDB from TypeScript; connect to SSDiskDB gRPC server
- Search intent: Connection question
- SEO title: How Do I Connect to SSDiskDB?
- Meta description: Connect locally with the Node.js SDK or remotely through configured HTTP RPC or gRPC credentials; choose the right setup for your application.
- Related internal links: /sdks/nodejs/, /grpc/, /rest-api/, /security/authentication/
- Implementation status: Published; verified against repository source.

## /guides/how-to-use-hashes/

- Page name: How to Use Hashes in SSDiskDB
- Primary keyword: how to use hashes in SSDiskDB
- Secondary keywords: SSDiskDB hset hget example; Node.js hash field API; persistent hash records
- Long-tail keywords: store fields with hset in SSDiskDB; read hash values with hgetall
- Search intent: Data structure tutorial
- SEO title: How to Use Hashes in SSDiskDB
- Meta description: Create field-oriented records with SSDiskDB hashes, set and retrieve individual fields, read a collection, and review supported transports and limits.
- Related internal links: /features/hashes/, /rest-api/, /grpc/, /api/
- Implementation status: Published; verified against repository source.

## /guides/

- Page name: SSDiskDB Guides | Practical Node.js Tutorials
- Primary keyword: SSDiskDB tutorials
- Secondary keywords: SSDiskDB how-to guides; Node.js database tutorials; LevelDB examples
- Long-tail keywords: how to use SSDiskDB in a Node.js application; SSDiskDB code examples by feature
- Search intent: Browse tutorials
- SEO title: SSDiskDB Guides | Practical Node.js Tutorials
- Meta description: Follow source-verified SSDiskDB tutorials for installation, TTL expiration, Pub/Sub, gRPC, HTTP RPC, TLS, Docker, JSON, and application caching.
- Related internal links: /guides/how-to-install-ssdiskdb/, /guides/how-to-set-ttl-in-ssdiskdb/, /guides/how-to-use-pubsub/, /guides/how-to-connect-ssdiskdb-using-grpc/, /guides/how-to-enable-tls/, /guides/how-to-use-ssdiskdb-as-cache/
- Implementation status: Published; verified against repository source.

## /questions/

- Page name: SSDiskDB Questions | Direct Technical Answers
- Primary keyword: SSDiskDB questions
- Secondary keywords: SSDiskDB FAQ; SSDiskDB technical questions; LevelDB Node.js FAQ
- Long-tail keywords: does SSDiskDB support a feature; what is SSDiskDB used for
- Search intent: Browse technical FAQs
- SEO title: SSDiskDB Questions | Direct Technical Answers
- Meta description: Get direct answers about SSDiskDB storage, LevelDB, TTL, HTTPS, Redis compatibility, installation, and local or remote connection choices.
- Related internal links: /questions/what-is-ssdiskdb/, /questions/is-ssdiskdb-a-redis-alternative/, /questions/does-ssdiskdb-support-ttl/, /questions/does-ssdiskdb-support-https/, /questions/how-does-ssdiskdb-store-data/, /questions/how-to-connect-ssdiskdb/
- Implementation status: Published; verified against repository source.

## /troubleshooting/

- Page name: SSDiskDB Troubleshooting | Connection and TTL Issues
- Primary keyword: SSDiskDB troubleshooting
- Secondary keywords: SSDiskDB connection errors; debug TTL expiration; gRPC setup issues
- Long-tail keywords: fix connection refused in SSDiskDB; debug SSDiskDB keys that do not expire
- Search intent: Find troubleshooting guidance
- SEO title: SSDiskDB Troubleshooting | Connection and TTL Issues
- Meta description: Diagnose common SSDiskDB setup problems by checking TTL units, listener ports, remote identity, database path, and transport-specific TLS settings.
- Related internal links: /troubleshooting/connection-refused/, /troubleshooting/ttl-not-working/, /grpc/, /security/tls/
- Implementation status: Published; verified against repository source.

## /developer-tools/

- Page name: SSDiskDB Developer Tools | CLI and Dashboard
- Primary keyword: SSDiskDB developer tools
- Secondary keywords: SSDiskDB CLI reference; SSDiskDB dashboard; Node.js database tooling
- Long-tail keywords: manage SSDiskDB from the CLI; inspect SSDiskDB data in a web dashboard
- Search intent: Browse developer tools
- SEO title: SSDiskDB Developer Tools | CLI and Dashboard
- Meta description: Use SSDiskDB's command-line interface, authenticated dashboard, and Node.js client tools for local development and controlled operations.
- Related internal links: /cli/, /dashboard/, /sdks/nodejs/, /security/
- Implementation status: Published; verified against repository source.

