"""Compares engine builds or settings under load, side by side (phase 18).

benchmarks/load measures one build at a time. Here all variants run at once and
take turns inside every run, so a laptop that heats up or gets busy slows all of
them alike: use it to decide whether one change helps.

  go build -C benchmarks/ab -o ../../engine/target/benchload.exe .
  python benchmarks/ab/run.py --engine old=<exe> --engine new=<exe>[,flag,value...]
 All database folders are temporary (SSDB_BENCH_DIR chooses the disk).
"""
import argparse
import contextlib
import json
import os
from pathlib import Path
import platform
import secrets
import socket
import statistics
import subprocess
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "benchmarks"))
import run as paired  # noqa: E402  (shared helpers: ports, registration, clean stop)

exe = ".exe" if os.name == "nt" else ""
load = root / "engine/target" / ("benchload" + exe)
sampler = root / "benchmarks/process_sample.py"
READS = ["get-hot", "get-missing", "mget-10"]
WRITES = ["set", "mix"]


@contextlib.contextmanager
def engine(binary, flags, folder, key, durability, first):
    http, grpc, admin, resp = [paired.free_port() for _ in range(4)]
    argv = [str(binary), "--path", str(folder), "--host", "127.0.0.1", "--port", str(http), "--grpc-port", str(grpc),
            "--admin-port", str(admin), "--resp-port", str(resp), "--durability", durability, *flags]
    env = {k: v for k, v in os.environ.items() if not k.startswith(("SSDISKDB_", "OTEL_"))}
    with tempfile.TemporaryFile() as log:
        group = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0
        process = subprocess.Popen(argv, env=env, stdout=log, stderr=subprocess.STDOUT, creationflags=group)
        try:
            for _ in range(300):
                if process.poll() is not None:
                    log.seek(0)
                    raise RuntimeError(log.read().decode(errors="replace"))
                with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", grpc), timeout=.1):
                    break
                time.sleep(.1)
            else:
                raise RuntimeError("server startup timeout")
            if first:
                paired.register_rust(admin, (folder / "admin.token").read_text().strip(), key)
            yield {"pid": process.pid, "grpc": f"127.0.0.1:{grpc}", "resp": f"127.0.0.1:{resp}"}
        finally:
            if process.poll() is None:
                try:
                    paired.stop_control(folder)
                    process.wait(timeout=30)
                except Exception:
                    process.kill()
                    raise


def sample(pid):
    return json.loads(subprocess.check_output([sys.executable, str(sampler), str(pid)]))


def client(server, key, protocol, *flags):
    result = subprocess.run([str(load), "-protocol", protocol, "-address", server[protocol], *flags],
                            env=dict(os.environ, SSDB_BENCH_KEY=key), text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr)
    return result.stdout


def parse_engine(text):
    label, _, rest = text.partition("=")
    path, *flags = rest.split(",")
    return label, Path(path), flags


def cell(row):
    return (row["durability"], row["protocol"], row["workload"], row["connections"])


def summary(rows, engines):
    """Median of the runs; the spread is (highest - lowest) / median."""
    lines = []
    for durability in dict.fromkeys(r["durability"] for r in rows):
        head = "| Protocol | Workload | Conns |" + "".join(
            f" {e} ops/s | spread | p50 ms | p99 ms | CPU µs/op |" for e in engines)
        if len(engines) > 1:
            head += "".join(f" {e} / {engines[0]} |" for e in engines[1:])
        lines += [f"\n`{durability}` durability:\n", head, "|---|---|---:|" + "---:|" * (head.count("|") - 4)]
        for key in dict.fromkeys(cell(r) for r in rows if r["durability"] == durability):
            line = f"| {key[1]} | {key[2]} | {key[3]} |"
            speeds = []
            for name in engines:
                runs = [r for r in rows if r["engine"] == name and cell(r) == key]
                middle = lambda field: statistics.median(r[field] for r in runs)
                speed = [r["perSecond"] for r in runs]
                speeds.append(middle("perSecond"))
                line += (f" {speeds[-1]:,.0f} | {(max(speed) - min(speed)) / speeds[-1]:.0%} | {middle('p50Ms'):.3f} |"
                         f" {middle('p99Ms'):.3f} | {middle('cpuUsPerOp'):.1f} |")
            line += "".join(f" {s / speeds[0]:.2f}x |" for s in speeds[1:])
            lines.append(line)
    return "\n".join(lines) + "\n"


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--engine", action="append", type=parse_engine, metavar="LABEL=PATH[,FLAG,VALUE...]")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--connections", default="1,8,64")
    parser.add_argument("--protocols", default="grpc,resp")
    parser.add_argument("--durability", default="async,sync")
    parser.add_argument("--workloads", default=",".join(READS + WRITES))
    parser.add_argument("--keys", default="100000")
    parser.add_argument("--duration", default="2s")
    parser.add_argument("--rate", default="0", help="operations per second for every engine (0: as fast as possible)")
    parser.add_argument("--output", help="write every row here as JSON")
    args = parser.parse_args()
    engines = args.engine or [("engine", paired.rust, [])]
    names = [e[0] for e in engines]
    key = "ssdb_bench" + secrets.token_hex(16)
    rows = []
    with tempfile.TemporaryDirectory(prefix="ssdb-load-", dir=os.environ.get("SSDB_BENCH_DIR")) as directory:
        folders = {name: Path(directory) / name for name in names}
        for name, binary, flags in engines:
            with engine(binary, flags, folders[name], key, "async", True) as server:
                client(server, key, "grpc", "-workload", "seed", "-keys", args.keys)
        for run_number in range(args.runs):
            for durability in args.durability.split(","):
                # Reads do not depend on durability: measured once.
                loads = [w for w in args.workloads.split(",") if durability == "async" or w in WRITES]
                order = engines[run_number % len(engines):] + engines[:run_number % len(engines)]
                with contextlib.ExitStack() as stack:
                    servers = {name: stack.enter_context(engine(binary, flags, folders[name], key, durability, False))
                               for name, binary, flags in order}
                    for protocol in args.protocols.split(","):
                        for workload in loads:
                            for connections in args.connections.split(","):
                                for name, _, _ in order:
                                    server = servers[name]
                                    before = sample(server["pid"])
                                    row = json.loads(client(server, key, protocol, "-workload", workload, "-keys", args.keys,
                                                            "-connections", connections, "-duration", args.duration, "-rate", args.rate))
                                    after = sample(server["pid"])
                                    row.update(engine=name, run=run_number + 1, durability=durability, rss=after["rss"],
                                               cpuUsPerOp=(after["cpu_ms"] - before["cpu_ms"]) * 1000 / row["allOps"])
                                    rows.append(row)
            print(f"run {run_number + 1} of {args.runs} done", file=sys.stderr, flush=True)
    if args.output:
        report = {"system": platform.platform(), "hardware": paired.hardware(), "logicalCores": os.cpu_count(),
                  "keys": int(args.keys), "engines": {n: f for n, _, f in engines}, "rows": rows}
        Path(args.output).write_text(json.dumps(report, indent=1) + "\n", encoding="utf-8")
    print(summary(rows, names))


if __name__ == "__main__":
    main()
