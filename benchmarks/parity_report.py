"""Writes results.md from results-parity.json (step 14.0) and results.json (step 6.20)."""
import json
from pathlib import Path
from statistics import median

folder=Path(__file__).resolve().parent
result=json.loads((folder/"results-parity.json").read_text(encoding="utf-8"))
old={v["name"]:{r["name"]:r["opsPerSecond"] for r in v["rows"]} for v in json.loads((folder/"results.json").read_text(encoding="utf-8"))["variants"]}
runs=[{(r["variant"],r["name"]):r for r in rows} for rows in result["runs"]]
names=[r["name"] for r in result["runs"][0] if r["variant"]=="node-cache0-bloom0"]
pairs=[("node-cache0-bloom0","rust-cache0-bloom0"),("node-cache4096-bloom0","rust-cache4096-bloom0"),("node-cache4096-bloom0","rust-cache4096-bloom10")]
mid=lambda variant,name,field:median(run[variant,name][field] for run in runs)
hardware=result["hardware"]
lines=["# Rust engine and Node 0.5 side by side (step 14.0)","",
f"Measured {result['date']} on {result['system']}, {hardware['cpu']}, {result['logicalCores']} logical cores, {hardware['ramBytes']/2**30:.2f} GiB RAM, Node {result['node']}. Same client (the 0.x Node client over loopback gRPC), same operations, `async` writes, 8 MiB LevelDB block cache and 4 MiB write buffer on both sides.","",
f"Each of the {len(runs)} runs starts all five engines on new folders, seeds {result['count']} records, restarts them and checks a known record. Every operation is then cut into ten slices and the engines take turns, so other programs on the machine slow every engine alike; it was a desktop in normal use. Every reply is checked. `cacheN` is the number of records in the value cache (0 is off), `bloomN` the Bloom filter bits per key. The throughput and latency include the client's own work, which is why `reconnect-get` (connect, one `GET`, close) is close to even.","",
"The step 6.20 ratios come from one run that measured one engine after the other; its data is in `results.json`.",""]
slower=[];rows=0
for a,b in pairs:
    lines+=[f"## {b} against {a}","","| Operation | Node ops/s | Rust ops/s | Rust / Node | Each run | Step 6.20 | Node p99 ms | Rust p99 ms | Node CPU µs/op | Rust CPU µs/op |","|---|---:|---:|---:|---|---:|---:|---:|---:|---:|"]
    for name in names:
        each=[run[b,name]["opsPerSecond"]/run[a,name]["opsPerSecond"] for run in runs];ratio=median(each);rows+=1
        if min(each)<1:slower.append((b,name,ratio,min(each)))
        lines.append(f"| {name} | {mid(a,name,'opsPerSecond'):.0f} | {mid(b,name,'opsPerSecond'):.0f} | {ratio:.2f}x | {', '.join(f'{x:.2f}' for x in each)} | {old[b][name]/old[a][name]:.2f}x | {mid(a,name,'p99Ms'):.2f} | {mid(b,name,'p99Ms'):.2f} | {mid(a,name,'cpuUsPerOp'):.0f} | {mid(b,name,'cpuUsPerOp'):.0f} |")
    lines.append("")
below=[s for s in slower if s[2]<1]
lines+=["Each value is the median of the runs. The ratio is the median of the ratios inside each run.","",
"## Throughput gate","",f"{rows-len(below)} of {rows} comparisons match or exceed Node 0.5."]
if slower:lines+=["","Below Node in at least one run:"]+[f"- {b}, {n}: median {r:.2f}x, lowest {m:.2f}x" for b,n,r,m in slower]
else:lines+=["No comparison was below Node in any run."]
lines+=["","The engine before and after Phase 18 at the same request rate, p99 included: [results-phase-18-ab.md](results-phase-18-ab.md)."]
lines+=["","## Memory","","Resident memory of the engine after the last operation, median of the runs:",""]
lines+=[f"- {v}: {mid(v,names[-1],'rssMiB'):.0f} MiB" for v in dict.fromkeys(v for p in pairs for v in p)]
lines+=["","## Run it again","","```","cargo build --release --locked --manifest-path engine/Cargo.toml -p ssdb-server","python benchmarks/parity.py          # three runs","python benchmarks/parity_report.py","```","",
"It needs `engine/target/grpcurl` and `legacy/node-0.x/dist`. `SSDB_TEST_NODE20` names a Node that fits the 0.5 native modules."]
(folder/"results.md").write_text("\n".join(lines)+"\n",encoding="utf-8",newline="\n")
print(f"{rows-len(below)} of {rows}; below in some run: {slower}")
