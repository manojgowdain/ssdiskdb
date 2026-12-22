# Comparing the Rust core with Node 0.5

Build the 0.x package in `legacy/node-0.x` first. Use a Node executable matching
the native SQLite module. The runner uses `SSDB_TEST_NODE20` if set, otherwise
it runs `node` on PATH. Run these checks from `engine/`.

```sh
node crates/ssdb-compat/node-driver.test.cjs
cargo run --release -p ssdb-compat --bin differential -- 10000 1
cargo run --release -p ssdb-compat --bin differential -- 100000 10
```

Arguments are operations per seed, number of seeds and optional first seed
(default 1). To repeat seed 7, use `100000 1 7`. Operation indexes in failure
messages start at zero. Each seed starts with two new temporary LevelDB
folders. The runner shuffles the Node data catalog, calls every operation,
then randomly selects more operations. It uses a small shared keyspace so
reads, writes, overwrites, expiry and errors interact. Flushes and statistics
are sampled less often to keep more data live between checks.

The driver accepts one JSON object per line on standard input. A request
such as `{"op":"set","args":["x",42],"now":1700000000000}` returns
`{"ok":1}`. Values use the Node wire tags. Failures return an `error` string
with the exception name and message. Only catalog operations and two
inspection requests are allowed. `$catalog` lists names and example arguments.
`$dump` returns hex key/value pairs in storage order. Closing stdin closes
the database and removes the temporary directory.

Both engines use the same millisecond clock and the same uniform sample for
`randomkey`. The runner compares serialized results and errors, then checks
every key and value in the final dump, including configuration markers and
derived rows. For `stats`, it checks that latency percentiles are ordered
and the mean is within the observed range on each engine. It compares the
remaining fields, including counts and errors, without comparing elapsed
execution times. Use the phase 6 benchmarks for throughput measurements.
