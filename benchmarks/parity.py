"""Step 14.0, the release gate: Node 0.5 and the Rust engine side by side, three runs.

Every run starts all engines on new disposable folders, seeds them, restarts them
and lets them take turns (parity.cjs). Writes results-parity.json; report with
parity_report.py."""
import argparse
from concurrent.futures import ThreadPoolExecutor, wait
import contextlib
import json
import os
from pathlib import Path
import platform
import secrets
import subprocess
import tempfile
import time

import run

variants=[("node",0,0),("rust",0,0),("node",4096,0),("rust",4096,0),("rust",4096,10)]
label=lambda v:"{}-cache{}-bloom{}".format(*v)

@contextlib.contextmanager
def engines(folder,keys,startup):
    """All engines, started and stopped together: neither is measured."""
    servers=[run.server(v[0],folder/label(v),v[1],v[2],keys[v],startup) for v in variants]
    with ThreadPoolExecutor(len(servers)) as pool:
        starting=[pool.submit(s.__enter__) for s in servers]
        wait(starting)
        try:yield [dict(name=label(v),url=f.result()["SSDB_BENCH_URL"],pid=int(f.result()["SSDB_BENCH_PID"])) for v,f in zip(variants,starting)]
        finally:
            for stopping in [pool.submit(s.__exit__,None,None,None) for s,f in zip(servers,starting) if not f.exception()]:stopping.result()

def session(folder,keys,startup,rows=None):
    with engines(folder,keys,startup) as targets:
        env=dict(os.environ,SSDB_PARITY_TARGETS=json.dumps(targets),SSDB_BENCH_COUNT=str(run.count),SSDB_BENCH_SEED="1" if startup else "")
        if rows:env["SSDB_PARITY_ROWS"]=rows
        out=subprocess.run([run.node,str(run.root/"benchmarks/parity.cjs")],env=env,check=True,text=True,stdout=subprocess.PIPE).stdout
    return [json.loads(l) for l in out.splitlines() if l.startswith("{")]

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--output",default=str(run.root/"benchmarks/results-parity.json"))
    parser.add_argument("--runs",type=int,default=3)
    parser.add_argument("--rows",help="only these operations, comma separated")
    args=parser.parse_args()
    result={"system":platform.platform(),"hardware":run.hardware(),"logicalCores":os.cpu_count(),"node":subprocess.check_output([run.node,"--version"],text=True).strip(),"date":time.strftime("%Y-%m-%d"),"count":run.count,"runs":[]}
    for number in range(args.runs):
        started=time.monotonic()
        keys={v:"ssdb_bench"+secrets.token_hex(16) for v in variants}
        with tempfile.TemporaryDirectory(prefix="ssdb-parity-") as directory:
            session(Path(directory),keys,True)
            result["runs"].append(session(Path(directory),keys,False,args.rows))
        Path(args.output).write_text(json.dumps(result,indent=1)+"\n",encoding="utf-8")
        print(f"run {number+1}: {time.monotonic()-started:.0f} s",flush=True)
    names=[r["name"] for r in result["runs"][0] if r["variant"]==label(variants[0])]
    for a,b in [(0,1),(2,3),(2,4)]:
        print(label(variants[b]),"/",label(variants[a]))
        for name in names:
            ratio=[(lambda s:s[label(variants[b])]/s[label(variants[a])])({r["variant"]:r["opsPerSecond"] for r in rows if r["name"]==name}) for rows in result["runs"]]
            print(f"  {name:16}"," ".join(f"{x:.2f}x" for x in ratio))
