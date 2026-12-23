"""Run the Phase 18 matrix against disposable Rust server folders."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "benchmarks"))
from run import hardware, stop_control  # existing disposable benchmark helpers

EXE = ".exe" if os.name == "nt" else ""
KEY = "ssdb_corpus_app_a_0000000000000001"
OPS = ("hot", "miss", "set", "mget10", "mix")


def ports(count):
    with contextlib.ExitStack() as stack:
        listeners = [stack.enter_context(socket.socket()) for _ in range(count)]
        for listener in listeners:
            listener.bind(("127.0.0.1", 0))
        return [listener.getsockname()[1] for listener in listeners]


@contextlib.contextmanager
def server(binary, durability, extra, schema):
    with tempfile.TemporaryDirectory(prefix="ssdb-perf-") as temp:
        folder = Path(temp)
        shutil.copyfile(ROOT / "conformance/corpus/sqlite/v0.5-config.sqlite", folder / "ssdiskdb-config.sqlite")
        http, grpc, resp, admin = ports(4)
        token = secrets.token_hex(32)
        env = {k: v for k, v in os.environ.items() if not k.startswith(("SSDISKDB_", "OTEL_"))}
        env.update(NO_COLOR="1", SSDISKDB_METRICS_TOKEN=token)
        if schema == "v2":
            subprocess.run([str(binary), "migrate-config", "up", "--path", str(folder), "--yes"],
                           cwd=folder, env=env, stdout=subprocess.DEVNULL, check=True)
        argv = [str(binary), "--path", str(folder), "--host", "127.0.0.1", "--port", str(http),
                "--grpc-port", str(grpc), "--resp-port", str(resp), "--admin-port", str(admin),
                "--durability", durability, *extra]
        with tempfile.TemporaryFile(mode="w+b") as log:
            proc = subprocess.Popen(argv, cwd=folder, env=env, stdout=log, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + 30
                while True:
                    if proc.poll() is not None or time.monotonic() > deadline:
                        log.seek(0)
                        raise RuntimeError(f"Engine failed to start: {log.read().decode(errors='replace')}")
                    try:
                        with urlopen(f"http://127.0.0.1:{http}/health", timeout=1) as response:
                            if response.status == 200:
                                break
                    except OSError:
                        time.sleep(0.1)
                yield {"pid": proc.pid, "metrics": f"http://127.0.0.1:{http}/metrics", "token": token,
                       "grpc": f"ssdiskdb+grpc://{KEY}@127.0.0.1:{grpc}/app-a",
                       "resp": f"redis://app-a:{KEY}@127.0.0.1:{resp}"}
            finally:
                if proc.poll() is None:
                    try:
                        stop_control(folder)
                        proc.wait(timeout=15)
                    except Exception:
                        proc.kill()
                        proc.wait(timeout=15)
                if proc.returncode != 0:
                    log.seek(0)
                    raise RuntimeError(f"Engine shutdown failed: {log.read().decode(errors='replace')}")


def sample(settings):
    result = json.loads(subprocess.check_output([sys.executable, str(ROOT / "benchmarks/process_sample.py"), str(settings["pid"])], text=True))
    with urlopen(Request(settings["metrics"], headers={"Authorization": "Bearer " + settings["token"]}), timeout=5) as response:
        for line in response.read().decode().splitlines():
            for name in ("ssdiskdb_cache_hits_total", "ssdiskdb_cache_misses_total"):
                if line.startswith(name + " "):
                    result[name] = float(line.split()[1])
    return result


def row(driver, settings, transport, clients, op, duration):
    env = dict(os.environ, SSDB_BENCH_URL=settings[transport])
    argv = [str(driver), "-transport", transport, "-clients", str(clients), "-op", op, "-duration", duration]
    with subprocess.Popen(argv, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        try:
            if proc.stdout.readline().strip() != "ready":
                raise RuntimeError("Load generator failed before measurement")
            before = sample(settings)
            proc.stdin.write("\n")
            proc.stdin.flush()
            result = json.loads(proc.stdout.readline())
            after = sample(settings)
            if proc.wait(timeout=30) != 0:
                raise RuntimeError("Load generator failed")
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=10)
    seconds = (after["sample_ns"] - before["sample_ns"]) / 1e9
    for source, target, denominator in (("cpu_ms", "cpuPercent", seconds * 10),
                                        ("read_bytes", "readMiBPerSecond", seconds * 2**20),
                                        ("write_bytes", "writeMiBPerSecond", seconds * 2**20)):
        result[target] = (after[source] - before[source]) / denominator if before[source] is not None and after[source] is not None else None
    result["rssMiB"] = after["rss"] / 2**20 if after["rss"] is not None else None
    hits, misses = (after.get(name, 0) - before.get(name, 0) for name in ("ssdiskdb_cache_hits_total", "ssdiskdb_cache_misses_total"))
    result["cacheHitPercent"] = hits * 100 / (hits + misses) if hits + misses else None
    result["ioKind"] = after["io_kind"]
    return dict(result, transport=transport, clients=clients, operation=op)


def median(rows, field):
    values = [r[field] for r in rows if r[field] is not None]
    return statistics.median(values) if values else None


def fmt(value, digits=2):
    return "n/a" if value is None else f"{value:.{digits}f}"


def save(path, data):
    """Write a complete checkpoint, then replace it with retries on Windows file contention."""
    content = json.dumps(data, indent=2) + "\n"
    temporary = path.with_suffix(path.suffix + ".tmp")
    for attempt in range(10):
        try:
            temporary.write_text(content, encoding="utf-8")
            temporary.replace(path)
            return
        except OSError:
            if attempt == 9:
                raise
            time.sleep(0.2 * (attempt + 1))


def report(data):
    lines = [f"# {data.get('label', 'Phase 18 performance baseline')}", "", f"Measured on {data['system']}, {data['hardware']['cpu']}, "
             f"{data['logicalCores']} logical cores, {fmt(data['hardware']['ramBytes']/2**30 if data['hardware']['ramBytes'] is not None else None)} GiB RAM.", "",
             "Cargo release binary, loopback Go SDK (gRPC Call) and go-redis RESP2, one persistent connection per worker. "
             f"Each run uses a fresh copy of the 0.5 configuration fixture (configuration schema {data['schema']}) and a new LevelDB folder. Defaults: value cache off, Bloom off, "
             "8 MiB block cache, 4 MiB write buffer. Tracing disabled. 1024 preloaded 64-byte strings; SET overwrites one key per worker. "
             "Mix combines 60% hot GET, 10% missing GET, 20% SET, and 10% MGET-10. Every reply and the final written values are checked. "
             f"Each row warms up for 200 ms, then measures {data['duration']} of closed-loop requests, allowing in-flight requests to finish. "
             f"MGET throughput counts requests, each with ten keys. Results show medians of {data['repetitions']} independent runs and min/max spread. "
             "CPU percentage is relative to one core; RSS is sampled after the row. Process counters include the sampling/readback overhead. "
             "Windows I/O measures file, socket and device transfers rather than physical disk traffic. "
             "Cache hit rate is unavailable when the counters do not advance.", "",
             f"Engine SHA-256: `{data['engineSha256']}`. Extra engine flags: `{data['extra']}`.", "",
             "## Network requests", "",
             "| Durability | Transport | Connections | Operation | Median req/s | Min–max req/s | P50 ms | P95 ms | P99 ms | P99 range ms | CPU % | RSS MiB | Read MiB/s | Write MiB/s | Cache hit % |",
             "|---|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    spreads = []
    for durability in ("async", "sync"):
        for transport in ("grpc", "resp"):
            for clients in (1, 8, 64):
                for op in OPS:
                    rows = [r for r in data["rows"] if (r["durability"], r["transport"], r["clients"], r["operation"]) == (durability, transport, clients, op)]
                    if not rows:
                        continue
                    rates = [r["opsPerSecond"] for r in rows]
                    spreads.append((max(rates)-min(rates))/statistics.median(rates)*100)
                    tails = [r["p99Ms"] for r in rows]
                    numbers = [fmt(median(rows, name)) for name in ("p50Ms", "p95Ms", "p99Ms")]
                    overhead = [fmt(median(rows, name)) for name in ("cpuPercent", "rssMiB", "readMiBPerSecond", "writeMiBPerSecond", "cacheHitPercent")]
                    lines.append(f"| {durability} | {transport} | {clients} | {op} | {statistics.median(rates):.0f} | {min(rates):.0f}–{max(rates):.0f} | " + " | ".join(numbers) + f" | {min(tails):.2f}–{max(tails):.2f} | " + " | ".join(overhead) + " |")
    if spreads:
        noisy = sum(s > 20 for s in spreads)
        lines += ["", f"Throughput spread (max minus min, divided by median): median {statistics.median(spreads):.1f}%, maximum {max(spreads):.1f}%; {noisy}/{len(spreads)} rows exceed 20%. Compare later changes against the full measured ranges, especially for variable rows."]
    if not data["layers"]:
        return "\n".join(lines + ["", "Internal layer measurements were outside this run. Individual network measurements are in the accompanying JSON.", ""])
    lines += ["", "## Hot point operations inside the engine", "", "One caller; direct LevelDB and AsyncStorage use the same encoded record as Core. Writes overwrite the same record; every read and final value is checked.", "",
              "| Durability | Layer | Operation | Median req/s | Min–max req/s | P50 μs | P95 μs | P99 μs |", "|---|---|---|---:|---:|---:|---:|---:|"]
    for sync in (False, True):
        for layer in ("leveldb", "async-storage", "core"):
            for op in ("get", "set"):
                rows = [r for r in data["layers"] if (r["sync"], r["layer"], r["operation"]) == (sync, layer, op)]
                if not rows:
                    continue
                rates = [r["opsPerSecond"] for r in rows]
                latencies = [fmt(median(rows, name)*1000) for name in ("p50Ms", "p95Ms", "p99Ms")]
                lines.append(f"| {'sync' if sync else 'async'} | {layer} | {op} | {statistics.median(rates):.0f} | {min(rates):.0f}–{max(rates):.0f} | " + " | ".join(latencies) + " |")
    lines += ["", "Individual measurements, sample counts and exact timings are in the accompanying JSON.", ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--engine", type=Path, default=ROOT / "engine/target/release" / ("ssdiskdb-server" + EXE))
    parser.add_argument("--driver", type=Path, default=ROOT / "engine/target" / ("load-bench" + EXE))
    parser.add_argument("--layers", type=Path, default=ROOT / "engine/target/release/examples" / ("perf_layers" + EXE))
    parser.add_argument("--duration", default="2s")
    parser.add_argument("--clients", type=int, nargs="+", default=[1, 8, 64])
    parser.add_argument("--operations", nargs="+", choices=OPS, default=OPS)
    parser.add_argument("--transports", nargs="+", choices=("grpc", "resp"), default=("grpc", "resp"))
    parser.add_argument("--durabilities", nargs="+", choices=("async", "sync"), default=("async", "sync"))
    parser.add_argument("--repetitions", type=int, default=3)
    parser.add_argument("--schema", choices=("v1", "v2"), default="v2")
    parser.add_argument("--output", type=Path, default=ROOT / "benchmarks/results-perf.json")
    parser.add_argument("--label", default="Phase 18 performance baseline")
    parser.add_argument("--extra", action="append", default=[], help="extra engine flag or value, using --extra=--flag")
    parser.add_argument("--layer-count", type=int, default=10_000)
    parser.add_argument("--skip-layers", action="store_true")
    parser.add_argument("--resume", action="store_true", help="keep complete server runs and rerun interrupted ones")
    args = parser.parse_args()
    if args.repetitions < 1 or any(n < 1 for n in args.clients):
        parser.error("positive repetitions and connection counts required")
    data = {"label": args.label, "system": platform.platform(), "hardware": hardware(), "logicalCores": os.cpu_count(), "duration": args.duration, "extra": args.extra, "repetitions": args.repetitions, "schema": args.schema,
            "engineSha256": hashlib.sha256(args.engine.read_bytes()).hexdigest(), "layerCount": args.layer_count,
            "engine": str(args.engine), "rows": [], "layers": []}
    expected = {(transport, clients, op) for transport in args.transports for clients in args.clients for op in args.operations}
    if args.resume:
        previous = json.loads(args.output.read_text(encoding="utf-8"))
        for field in ("system", "hardware", "logicalCores", "duration", "extra", "repetitions", "schema", "engineSha256", "layerCount"):
            if previous[field] != data[field]:
                raise ValueError(f"Cannot resume because {field} changed")
        data["rows"] = previous["rows"]
    for repetition in range(1, args.repetitions + 1):
        for durability in args.durabilities:
            prior_rows = [r for r in data["rows"] if (r["repetition"], r["durability"]) == (repetition, durability)]
            if len(prior_rows) == len(expected) and {(r["transport"], r["clients"], r["operation"]) for r in prior_rows} == expected:
                print(f"Keeping completed run {repetition}/{args.repetitions} {durability}", flush=True)
                continue
            data["rows"] = [r for r in data["rows"] if (r["repetition"], r["durability"]) != (repetition, durability)]
            with server(args.engine.resolve(), durability, args.extra, args.schema) as settings:
                subprocess.run([str(args.driver.resolve()), "-seed"], env=dict(os.environ, SSDB_BENCH_URL=settings["grpc"]), check=True)
                for transport in args.transports:
                    for clients in args.clients:
                        for op in args.operations:
                            result = row(args.driver.resolve(), settings, transport, clients, op, args.duration)
                            data["rows"].append(dict(result, durability=durability, repetition=repetition))
                            print(f"{repetition}/{args.repetitions} {durability} {transport} {clients:2} {op:6} {result['opsPerSecond']:9.0f} req/s p99 {result['p99Ms']:.2f}ms", flush=True)
                            save(args.output, data)
    if not args.skip_layers:
        raw = subprocess.check_output([str(args.layers.resolve())], env=dict(os.environ, SSDB_LAYER_COUNT=str(args.layer_count)), text=True)
        data["layers"] = [json.loads(line) for line in raw.splitlines()]
    save(args.output, data)
    args.output.with_suffix(".md").write_text(report(data), encoding="utf-8")


if __name__ == "__main__":
    main()
