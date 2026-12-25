# Phase 18 load benchmark

Build from the repository root using the existing native build prerequisites.

```sh
cd engine
cargo build --release --locked -p ssdb-server
cargo build --release --locked -p ssdb-core --example perf_layers
cd ../benchmarks/load
go build -o ../../engine/target/load-bench .
cd ../..
python -B benchmarks/load/run.py --duration 1500ms --layer-count 10000
```

On Windows, use `load-bench.exe` as the Go output filename and the managed Python executable if `python` is unavailable. The script discovers the `.exe` engine and example automatically.

The runner starts six isolated servers (three runs for each durability mode). Every server uses a temporary copy of the configuration fixture migrated to schema v2, free loopback ports, and a new data folder. Use `--schema v1` to measure legacy plaintext-key authentication. It checks each reply, measures request latency and throughput, and captures process CPU, RSS, I/O and cache counters. The default output is `benchmarks/results-perf.json` and its Markdown report.

If interrupted, repeat the same command with `--resume`. It verifies the binary hash, machine and benchmark settings, retains completed server runs, and restarts any incomplete server run in a fresh folder.

For a comparison, keep the same engine settings and workload duration, specify a different `--engine` binary or `--extra` engine flags, and use `--output` to keep the baseline results. For a focused experiment, `--clients`, `--operations`, `--transports`, `--durabilities`, and `--skip-layers` select a subset of the matrix. An extra engine flag and value are passed separately, for example `--extra=--cache --extra=4096`.

Run `python benchmarks/load/compare.py benchmarks/results-perf.json <candidate.json>` to compare medians, tail latencies and disjoint throughput ranges.

The Go load generator uses `SSDB_BENCH_URL` to open the requested transport and reads one line on stdin after warmup to synchronize with the sampler. Unsupported replies or failed readbacks make the run fail.

# Benchmark 2: 0.5 and 1.0 side by side

`versus.py` starts the published 0.5 server and the Rust engine, each with its own defaults, gives both the same data and lets them take turns. Build the engine and the load generator as above and install 0.5 in a folder of its own (`npm install @manojgowdain/ssdiskdb@0.5`), then:

```sh
python benchmarks/load/versus.py --system Linux --node-cli <folder>/node_modules/@manojgowdain/ssdiskdb/dist/cjs/cli/index.js
```

It takes about ten minutes and replaces that system's part of `benchmarks/results-2.json`, `results-2.md` and `dashboard/web/src/benchmark.json`, which the dashboard shows. `--report` writes the last two again. Close other programs first.
