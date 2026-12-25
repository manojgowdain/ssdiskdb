"""Benchmark 2 (step 14.9): SSDiskDB 0.5 (Node.js) and the 1.0 engine (Rust), side by side.

Both run with their own default settings on a new folder each, get the same data and take
turns, one operation at a time, so anything else on the computer slows both. The Go load
generator checks every reply. Three runs; see README.md for how to run it.

  python benchmarks/load/versus.py --node-cli <0.5 cli/index.js> --system linux
  python benchmarks/load/versus.py --report        # results-2.md from results-2.json
"""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "benchmarks"))
from run import free_port, hardware, stop_control  # noqa: E402

EXE = ".exe" if os.name == "nt" else ""
KEY = "ssdb_corpus_app_a_0000000000000001"

OPS = {"random": "GET, large folder", "hot": "GET, hot key", "miss": "GET, missing key", "set": "SET", "ttlset": "SET with expiry",
       "mget10": "MGET 10 keys", "mget100": "MGET 100 keys", "mset10": "MSET 10 keys", "mset100": "MSET 100 keys",
       "scan100": "Scan a page of 100", "mix": "Mixed"}
ENGINES = ("node", "rust")


def fmt(value, digits=2):
    return f"{value:,.{digits}f}"


def save(path, data):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
    temporary.replace(path)


def cpu_name():
    with contextlib.suppress(OSError):
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    return hardware()["cpu"]


def sample(pid):
    return json.loads(subprocess.check_output([sys.executable, str(ROOT / "benchmarks/process_sample.py"), str(pid)], text=True))


def environment():
    return dict({k: v for k, v in os.environ.items() if not k.startswith(("SSDISKDB_", "OTEL_"))}, NO_COLOR="1")


@contextlib.contextmanager
def server(kind, folder, args):
    http, grpc, resp, admin = (free_port() for _ in range(4))
    argv = [args.node, str(args.node_cli), "start"] if kind == "node" else [str(args.engine), "--admin-port", str(admin)]
    argv += ["--path", str(folder), "--host", "127.0.0.1", "--port", str(http), "--grpc-port", str(grpc), "--resp-port", str(resp)]
    with tempfile.TemporaryFile() as log:
        began = time.monotonic()
        proc = subprocess.Popen(argv, cwd=folder, env=environment(), stdout=log, stderr=subprocess.STDOUT)

        def failed(message):
            log.seek(0)
            return RuntimeError(f"{kind}: {message}: {log.read().decode(errors='replace')[-2000:]}")
        try:
            while True:
                if proc.poll() is not None or time.monotonic() > began + 60:
                    raise failed("did not start")
                # A refused connection takes Windows half a second to report, so give up on it early.
                with contextlib.suppress(OSError), socket.create_connection(("127.0.0.1", http), timeout=0.02):
                    with urlopen(f"http://127.0.0.1:{http}/health", timeout=5):
                        break
                time.sleep(0.01)
            yield {"pid": proc.pid, "startMs": (time.monotonic() - began) * 1000,
                   "grpc": f"ssdiskdb+grpc://{KEY}@127.0.0.1:{grpc}/app-a", "resp": f"redis://app-a:{KEY}@127.0.0.1:{resp}"}
        finally:
            if proc.poll() is None:
                try:
                    stop_control(folder)
                    proc.wait(timeout=30)
                except Exception:
                    proc.kill()
                    proc.wait(timeout=15)
        if proc.returncode != 0:
            raise failed(f"stopped with {proc.returncode}")


def row(args, target, transport, clients, op):
    argv = [str(args.driver), "-transport", transport, "-clients", str(clients), "-op", op, "-duration", args.duration, "-big", str(args.big)]
    with subprocess.Popen(argv, env=dict(os.environ, SSDB_BENCH_URL=target[transport]), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        try:
            if proc.stdout.readline().strip() != "ready":
                raise RuntimeError(f"{op} over {transport} failed before the measurement")
            before = sample(target["pid"])
            proc.stdin.write("\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
            after = sample(target["pid"])
            if proc.wait(timeout=30) != 0 or not line:
                raise RuntimeError(f"{op} over {transport} gave a wrong reply")
        finally:
            if proc.poll() is None:
                proc.kill()
    result = json.loads(line)
    result["cpuUsPerOp"] = (after["cpu_ms"] - before["cpu_ms"]) * 1000 / result["requests"]
    result["rssMiB"] = after["rss"] / 2**20
    return {k: round(v, 4) if isinstance(v, float) else v for k, v in result.items()}


def size(folder):
    return sum(f.stat().st_size for f in folder.rglob("*") if f.is_file())


def repetition(args, number, data, checkpoint):
    with tempfile.TemporaryDirectory(prefix="ssdb-versus-", ignore_cleanup_errors=True) as temp:
        folders = {kind: Path(temp) / kind for kind in ENGINES}
        facts = {kind: {"engine": kind, "run": number} for kind in ENGINES}
        for kind, folder in folders.items():
            folder.mkdir()
            shutil.copyfile(ROOT / "conformance/corpus/sqlite/v0.5-config.sqlite", folder / "ssdiskdb-config.sqlite")
            if kind == "rust":  # what a new 1.0 install has
                subprocess.run([str(args.engine), "migrate-config", "up", "--path", str(folder), "--yes"], env=environment(), stdout=subprocess.DEVNULL, check=True)
            with server(kind, folder, args) as target:
                facts[kind].update(startMs=target["startMs"], emptyRssMiB=sample(target["pid"])["rss"] / 2**20)
                began = time.monotonic()
                subprocess.run([str(args.driver), "-seed", "-big", str(args.big)], env=dict(os.environ, SSDB_BENCH_URL=target["grpc"]), check=True)
                facts[kind]["seedSeconds"] = time.monotonic() - began
            facts[kind]["diskMiB"] = size(folder) / 2**20
        with server("node", folders["node"], args) as node, server("rust", folders["rust"], args) as rust:
            targets = {"node": node, "rust": rust}
            for op in OPS:
                for transport in ("resp", "grpc"):
                    for clients in args.clients:
                        for kind in ENGINES if (number + clients) % 2 else reversed(ENGINES):
                            result = row(args, targets[kind], transport, clients, op)
                            data["rows"].append(dict(run=number, engine=kind, transport=transport, clients=clients, operation=op, **result))
                checkpoint()
                print(f"run {number}/{args.runs} {op}", flush=True)
            for kind in ENGINES:
                facts[kind].update(reopenMs=targets[kind]["startMs"], endRssMiB=sample(targets[kind]["pid"])["rss"] / 2**20)
        data["facts"] += [{k: round(v, 2) if isinstance(v, float) else v for k, v in f.items()} for f in facts.values()]
        checkpoint()


def summary(system):
    """One entry per measured combination: medians, the ratio of each run and how far they spread."""
    found = {}
    for r in system["rows"]:
        found.setdefault((r["operation"], r["transport"], r["clients"]), {}).setdefault(r["engine"], {})[r["run"]] = r
    result = []
    for (op, transport, clients), engines in found.items():
        entry = {"operation": op, "transport": transport, "clients": clients}
        for kind, by_run in engines.items():
            rates = [r["opsPerSecond"] for r in by_run.values()]
            entry[kind] = {"ops": statistics.median(rates), "min": min(rates), "max": max(rates),
                           **{name: statistics.median(r[name] for r in by_run.values()) for name in ("p50Ms", "p95Ms", "p99Ms", "cpuUsPerOp", "rssMiB")}}
        ratios = sorted(engines["rust"][n]["opsPerSecond"] / engines["node"][n]["opsPerSecond"] for n in engines["rust"])
        entry.update(ratio=statistics.median(ratios), ratioMin=ratios[0], ratioMax=ratios[-1])
        result.append(entry)
    return result


def report(data):
    lines = ["# Benchmark 2: SSDiskDB 0.5 (Node.js) and 1.0 (Rust)", "",
             "Step 14.9. Both servers run on the same computer as the load generator, each with its own default settings, on a new "
             "folder with 1,024 values of 64 bytes and a large set of 1 KiB values. They are restarted after the data is written and "
             "then take turns, one operation at a time. The generator (Go, `benchmarks/load/`) keeps one open connection per worker, "
             "sends the next request when the answer has arrived and checks every answer. Numbers are medians of the runs; the range "
             "is the lowest and highest run. `async` writes, the default of both. CPU is the server's own processor time.", ""]
    for system in data["systems"]:
        entries = summary(system)
        ahead = sum(e["ratio"] > 1 for e in entries)
        lines += [f"## {system['name']}", "", f"{system['date']}. {system['system']}, {system['cpu']}, {system['logicalCores']} logical cores, {system['ramGiB']} GiB RAM. "
                  f"SSDiskDB {system['nodeVersion']} on Node.js {system['node']}; 1.0 engine SHA-256 `{system['engineSha256'][:16]}`. "
                  f"{system['runs']} runs, {system['duration']} per row, {system['big']:,} records of 1 KiB. "
                  f"1.0 is faster in {ahead} of {len(entries)} rows.", "",
                  "| | 0.5 (Node.js) | 1.0 (Rust) |", "|---|---:|---:|"]
        for name, label, digits in (("startMs", "Start, empty folder, ms", 0), ("reopenMs", "Start, large folder, ms", 0), ("diskMiB", "Folder on disk, MiB", 0),
                                    ("emptyRssMiB", "Memory after start, MiB", 0), ("endRssMiB", "Memory at the end, MiB", 0)):
            cells = []
            for kind in ENGINES:
                values = [f[name] for f in system["facts"] if f["engine"] == kind]
                cells.append(f"{fmt(statistics.median(values), digits)} ({fmt(min(values), digits)}–{fmt(max(values), digits)})")
            lines.append(f"| {label} | {' | '.join(cells)} |")
        for transport, title in (("resp", "Redis protocol"), ("grpc", "gRPC")):
            lines += ["", f"### {title}", "", "| Operation | Connections | 0.5 ops/s | 1.0 ops/s | 1.0 / 0.5 | Range | 0.5 p50 / p95 / p99 ms | 1.0 p50 / p95 / p99 ms | 0.5 CPU µs/op | 1.0 CPU µs/op |",
                      "|---|---:|---:|---:|---:|---|---:|---:|---:|---:|"]
            for e in sorted((e for e in entries if e["transport"] == transport), key=lambda e: (list(OPS).index(e["operation"]), e["clients"])):
                tail = [" / ".join(fmt(e[k][p]) for p in ("p50Ms", "p95Ms", "p99Ms")) for k in ENGINES]
                lines.append(f"| {OPS[e['operation']]} | {e['clients']} | {e['node']['ops']:,.0f} | {e['rust']['ops']:,.0f} | {e['ratio']:.2f}x | {e['ratioMin']:.2f}–{e['ratioMax']:.2f} | {tail[0]} | {tail[1]} | {e['node']['cpuUsPerOp']:.0f} | {e['rust']['cpuUsPerOp']:.0f} |")
        lines.append("")
    lines += ["Mixed is 60% hot GET, 20% SET, 10% missing GET and 10% MGET of 10 keys. Over the Redis protocol a scan page has keys only; "
              "over gRPC it has the values too. MGET and MSET count calls, not keys.", ""]
    return "\n".join(lines)


def dashboard(data):
    """What the dashboard shows: the medians only."""
    result = []
    for system in data["systems"]:
        facts = {kind: {name: round(statistics.median(f[name] for f in system["facts"] if f["engine"] == kind)) for name in ("reopenMs", "endRssMiB")} for kind in ENGINES}
        rows = [{"operation": OPS[e["operation"]], "transport": e["transport"], "clients": e["clients"], "ratio": round(e["ratio"], 2),
                 **{kind: {"ops": round(e[kind]["ops"]), "p99Ms": round(e[kind]["p99Ms"], 2)} for kind in ENGINES}} for e in summary(system)]
        result.append({"name": system["name"], "date": system["date"], "cpu": system["cpu"], "runs": system["runs"], "facts": facts, "rows": rows})
    return {"systems": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--report", action="store_true", help="only write results-2.md and the dashboard's copy again")
    parser.add_argument("--system", default="windows" if os.name == "nt" else "linux", help="name of this system's section")
    parser.add_argument("--node", default="node")
    parser.add_argument("--node-cli", type=Path, help="cli/index.js of @manojgowdain/ssdiskdb@0.5")
    parser.add_argument("--node-version", default="0.5.0")
    parser.add_argument("--engine", type=Path, default=ROOT / "engine/target/release" / ("ssdiskdb-server" + EXE))
    parser.add_argument("--driver", type=Path, default=ROOT / "engine/target" / ("load-bench" + EXE))
    parser.add_argument("--duration", default="1s")
    parser.add_argument("--clients", type=int, nargs="+", default=[1, 8, 64])
    parser.add_argument("--big", type=int, default=200_000)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--output", type=Path, default=ROOT / "benchmarks/results-2.json")
    args = parser.parse_args()
    data = json.loads(args.output.read_text(encoding="utf-8")) if args.output.exists() else {"systems": []}
    if not args.report:
        if not args.node_cli:
            parser.error("--node-cli is needed")
        args.node_cli, args.engine, args.driver = args.node_cli.resolve(), args.engine.resolve(), args.driver.resolve()
        system = {"name": args.system, "date": time.strftime("%Y-%m-%d"), "system": platform.platform(), "cpu": cpu_name(), "logicalCores": os.cpu_count(),
                  "ramGiB": round(hardware()["ramBytes"] / 2**30, 1), "node": subprocess.check_output([args.node, "--version"], text=True).strip(),
                  "nodeVersion": args.node_version, "engineSha256": hashlib.sha256(args.engine.read_bytes()).hexdigest(),
                  "runs": args.runs, "duration": args.duration, "big": args.big, "facts": [], "rows": []}
        data["systems"] = [s for s in data["systems"] if s["name"] != args.system] + [system]
        for number in range(1, args.runs + 1):
            repetition(args, number, system, lambda: save(args.output, data))
    args.output.with_suffix(".md").write_text(report(data), encoding="utf-8")
    if args.output == ROOT / "benchmarks/results-2.json":
        (ROOT / "dashboard/web/src/benchmark.json").write_text(json.dumps(dashboard(data), indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
