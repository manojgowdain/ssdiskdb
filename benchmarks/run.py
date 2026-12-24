"""Paired Node 0.5/Rust loopback benchmark. All database folders are disposable."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import platform
import secrets
import signal
import socket
import sqlite3
import subprocess
import tempfile
import time

root=Path(__file__).resolve().parents[1]
rust=root/"engine/target/release"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
node=os.environ.get("SSDB_TEST_NODE20","node")
cli=root/"legacy/node-0.x/dist/cjs/cli/index.js"
workload=root/"benchmarks/workload.cjs"
grpcurl=root/"engine/target"/("grpcurl.exe" if os.name=="nt" else "grpcurl")
count=int(os.environ.get("SSDB_BENCH_COUNT","1000"))
if count<100:raise ValueError("At least 100 operations are required")
server_id="benchmark-client"

def hardware():
    if os.name=="nt":
        import ctypes as c
        import winreg
        class Memory(c.Structure):
            _fields_=[("length",c.c_ulong),("load",c.c_ulong)]+[(n,c.c_ulonglong) for n in ("total","available","page","page_available","virtual","virtual_available","extended")]
        memory=Memory();memory.length=c.sizeof(memory)
        ok=c.windll.kernel32.GlobalMemoryStatusEx(c.byref(memory))
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as cpu:
            name=winreg.QueryValueEx(cpu,"ProcessorNameString")[0].strip()
        return {"cpu":name,"ramBytes":memory.total if ok else None}
    return {"cpu":platform.processor(),"ramBytes":os.sysconf("SC_PHYS_PAGES")*os.sysconf("SC_PAGE_SIZE") if os.name=="posix" else None}

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0));return s.getsockname()[1]

def admin_token(folder):
    """The ports open before the engine has written its new token."""
    for _ in range(200):
        with contextlib.suppress(FileNotFoundError):
            token=(folder/"admin.token").read_text().strip()
            if len(token)==64:return token
        time.sleep(.05)
    raise RuntimeError("the engine wrote no admin token")

def register_rust(admin,token,key):
    subprocess.run([str(grpcurl),"-plaintext","-import-path",str(root/"proto"),"-proto","ssdiskdb/v1/admin.proto","-H","authorization: Bearer "+token,"-d",json.dumps({"address":server_id,"apiKey":key}),f"127.0.0.1:{admin}","ssdiskdb.admin.v1.SSDiskDBAdmin/UpsertServer"],check=True,stdout=subprocess.DEVNULL)

def stop_control(folder):
    # Both engines implement the same authenticated loopback endpoint.
    with contextlib.closing(sqlite3.connect(folder/"ssdiskdb-config.sqlite")) as db:
        host,port,token=db.execute("SELECT host,port,token FROM control_endpoint").fetchone()
    conn=http.client.HTTPConnection(host,port,timeout=10)
    try:
        conn.request("POST","/call",json.dumps({"admin":True,"method":"shutdown","args":[]}),{"Content-Type":"application/json","x-ssdiskdb-control-token":token})
        response=conn.getresponse();assert response.status==200,response.read()
    finally:conn.close()

@contextlib.contextmanager
def server(kind,folder,cache,bloom,key,startup):
    metrics=secrets.token_hex(32)
    env=dict(os.environ,SSDISKDB_METRICS_TOKEN=metrics)
    http,grpc,admin=[free_port() for _ in range(3)]
    if kind=="node":
        if startup:subprocess.run([node,str(cli),"server","add",server_id,key,"--path",str(folder)],check=True,stdout=subprocess.DEVNULL)
        argv=[node,str(cli),"start"]
    else:argv=[str(rust),"--admin-port",str(admin),"--bloom-bits-per-key",str(bloom)]
    argv+=["--path",str(folder),"--host","127.0.0.1","--port",str(http),"--grpc-port",str(grpc)]
    if cache or kind=="rust":argv+=["--cache",str(cache)] # the Rust cache is on unless it is set to 0
    if kind=="rust":argv+=["--block-cache-size",str(8<<20),"--write-buffer-size",str(4<<20)] # LevelDB's defaults, as Node 0.5 uses
    with tempfile.TemporaryFile(mode="w+b") as log:
        proc=subprocess.Popen(argv,env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
        try:
            for _ in range(300):
                if proc.poll() is not None:break
                try:
                    with socket.create_connection(("127.0.0.1",grpc),timeout=.1):
                        break
                except OSError:time.sleep(.1)
            else:raise RuntimeError("server startup timeout")
            if proc.poll() is not None:
                log.seek(0);raise RuntimeError(log.read().decode(errors="replace"))
            if kind=="rust" and startup:register_rust(admin,admin_token(folder),key)
            yield dict(SSDB_BENCH_URL=f"ssdiskdb+grpc://{key}@127.0.0.1:{grpc}/{server_id}",SSDB_BENCH_METRICS=f"http://127.0.0.1:{http}/metrics",SSDB_BENCH_TOKEN=metrics,SSDB_BENCH_PID=str(proc.pid),SSDB_BENCH_COUNT=str(count))
        finally:
            if proc.poll() is None:
                try:stop_control(folder);proc.wait(timeout=15)
                except Exception:
                    proc.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
                    proc.wait(timeout=15)
            if proc.returncode!=0:
                log.seek(0);print(log.read().decode(errors="replace"));raise RuntimeError("Engine did not shut down cleanly")

def run_variant(kind,cache,bloom):
    key="ssdb_bench"+secrets.token_hex(16)
    name=f"{kind}-cache{cache}-bloom{bloom}"
    print(name,flush=True)
    with tempfile.TemporaryDirectory(prefix="ssdb-benchmark-") as directory:
        folder=Path(directory)/"store"
        with server(kind,folder,cache,bloom,key,True) as settings:
            subprocess.run([node,str(workload)],env=dict(os.environ,**settings,SSDB_BENCH_SEED="1"),check=True)
        with server(kind,folder,cache,bloom,key,False) as settings:
            result=subprocess.run([node,str(workload)],env=dict(os.environ,**settings),check=True,text=True,stdout=subprocess.PIPE)
            rows=[json.loads(l) for l in result.stdout.splitlines() if l.startswith("{")]
    return dict(name=name,engine=kind,cacheEntries=cache,bloomBits=bloom,rows=rows,restartRecovery=True)

if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--output",default=str(root/"benchmarks/results.json"))
    parser.add_argument("--only",choices=["node","rust"])
    args=parser.parse_args()
    variants=[("node",0,0),("node",4096,0),("rust",0,0),("rust",4096,0),("rust",4096,10)]
    output={"system":platform.platform(),"hardware":hardware(),"logicalCores":os.cpu_count(),"node":subprocess.check_output([node,"--version"],text=True).strip(),"count":count,"variants":[]}
    for kind,cache,bloom in variants:
        if args.only and kind!=args.only:continue
        output["variants"].append(run_variant(kind,cache,bloom))
        Path(args.output).write_text(json.dumps(output,indent=2)+"\n",encoding="utf-8")
    print("Benchmark finished",flush=True)
