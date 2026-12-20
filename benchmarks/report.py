"""Render measured results. No thresholds or results are fabricated."""
import json
from pathlib import Path
import sys

folder=Path(__file__).resolve().parent
result=json.loads((folder/"results.json").read_text())
variants={v["name"]:v for v in result["variants"]}
fmt=lambda v,d=2:"unavailable" if v is None else f"{v:.{d}f}"
measurements=[]
for node,rust in [("node-cache0-bloom0","rust-cache0-bloom0"),("node-cache4096-bloom0","rust-cache4096-bloom0"),("node-cache4096-bloom0","rust-cache4096-bloom10")]:
    if node not in variants or rust not in variants:continue
    rows={r["name"]:r for r in variants[node]["rows"]}
    for row in variants[rust]["rows"]:
        n=rows[row["name"]]
        measurements.append((node,rust,row["name"],n["opsPerSecond"],row["opsPerSecond"],row["opsPerSecond"]/n["opsPerSecond"]))
lines=["# Paired Rust and Node 0.5 benchmark","",
f"Measured on {result['system']}, {result['hardware']['cpu']}, {result['logicalCores']} logical cores, {fmt(result['hardware']['ramBytes']/2**30 if result['hardware']['ramBytes'] else None)} GiB RAM. Both engines used the same Node {result['node']} client and loopback gRPC, fresh LevelDB folders and {result['count']} operations in single-key rows. Rust used the Cargo release profile.",
"",
"Each variant seeded data, shut down, reopened the folder and verified a known record before measuring. Each request was checked for correct results. Reopened reads start with an empty application cache; host filesystem caches were not flushed. Batches report requests per second and their item count in the raw JSON. Cache hit rate uses counter deltas and is unavailable when neither counter advances. CPU is engine process CPU as a percentage of one logical core. RSS is the end-of-row resident memory. Windows I/O counters include file, network and device transfers; they cannot isolate physical disk traffic. Linux uses process storage I/O counters. The raw JSON retains sample durations, item throughput, error counts and measurements.","",
"## Throughput comparison","",
"| Node configuration | Rust configuration | Operation | Node ops/s | Rust ops/s | Rust / Node |",
"|---|---|---|---:|---:|---:|"]
for a,b,name,x,y,ratio in measurements:lines.append(f"| {a} | {b} | {name} | {x:.0f} | {y:.0f} | {ratio:.2f}x |")
lines+=["","## Per-configuration measurements",""]
for variant in variants.values():
    lines.extend([f"### {variant['name']}","","| Operation | Ops/s | P50 ms | P95 ms | P99 ms | Cache hit % | CPU % | RAM MiB | I/O read MiB/s | I/O write MiB/s |","|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"])
    for row in variant["rows"]:
        cache=row["cacheHitRate"];read=row["readBytesPerSecond"];write=row["writeBytesPerSecond"]
        lines.append(f"| {row['name']} | {row['opsPerSecond']:.0f} | {fmt(row['p50Ms'],3)} | {fmt(row['p95Ms'],3)} | {fmt(row['p99Ms'],3)} | {fmt(cache*100 if cache is not None else None)} | {fmt(row['cpuPercent'])} | {fmt(row['rssMiB'])} | {fmt(read/2**20 if read is not None else None)} | {fmt(write/2**20 if write is not None else None)} |")
    lines.append("")
slower=[m for m in measurements if m[-1]<1]
lines+=["## Throughput gate","",f"{len(measurements)-len(slower)} of {len(measurements)} comparison rows met or exceeded the Node result. All measurements in results.json were retained, including slower rows."]
if slower:
    lines.extend(["","The benchmark follow-up is tracked in [Phase 14.0](../project-phases/phases/phase-14-release.md) before release packaging.","","Rows below the Node throughput:"]+[f"- {b} / {a}, {name}: {ratio:.2f}x" for a,b,name,_,_,ratio in slower])
lines+=["","Reproduce with `cargo build --release --manifest-path engine/Cargo.toml -p ssdb-server --offline`, `python benchmarks/run.py`, and `python benchmarks/report.py`. Set SSDB_TEST_NODE20 to a Node runtime matching the 0.5 native dependencies."]
(folder/"results.md").write_text("\n".join(lines)+"\n",encoding="utf-8")
