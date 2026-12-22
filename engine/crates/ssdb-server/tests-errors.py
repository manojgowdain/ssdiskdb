"""Compare the public HTTP error contract against a disposable Node reference."""
import contextlib
import http.client
import json
import os
import sqlite3
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from contextlib import contextmanager

ROOT=Path(__file__).resolve().parents[3]
NODE=os.environ.get("SSDB_TEST_NODE20","node")
CLI=ROOT/"legacy/node-0.x/dist/cjs/cli/index.js"
RUST=ROOT/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
AUTH={"X-API-Key":"ssdb_corpus_app_a_0000000000000001","X-Server-Id":"app-a"}
WRONG={**AUTH,"X-API-Key":"wrong"}
def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        return s.getsockname()[1]
def request(port,method,path,headers=None,body=None):
    conn=http.client.HTTPConnection("127.0.0.1",port,timeout=20)
    try:
        conn.request(method,path,body=body,headers=headers or {})
        res=conn.getresponse()
        raw=res.read().decode()
        content=res.getheader("Content-Type").split(";")[0]
        return res.status,content,json.loads(raw) if content=="application/json" else raw
    finally:
        conn.close()

@contextmanager
def server(kind,read_only):
    with tempfile.TemporaryDirectory(prefix="ssdb-errors-") as directory:
        folder=Path(directory)/"db";folder.mkdir()
        shutil.copyfile(ROOT/"conformance/corpus/sqlite/v0.5-config.sqlite",folder/"ssdiskdb-config.sqlite")
        db=sqlite3.connect(folder/"ssdiskdb-config.sqlite")
        db.execute("DELETE FROM meta WHERE key LIKE 'backup-manager:%'")
        db.commit();db.close()
        port=free_port()
        command=[NODE,str(CLI),"start","--grpc-port",str(free_port())] if kind=="node" else [str(RUST)]
        command+=["--path",str(folder),"--host","127.0.0.1","--port",str(port)]
        if read_only:command+=["--read-only"]
        with open(Path(directory)/"server.log","w+",encoding="utf-8") as log:
            proc=subprocess.Popen(command,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
            try:
                for _ in range(200):
                    try:
                        if request(port,"GET","/health")[0]==200:break
                    except OSError:pass
                    if proc.poll() is not None:break
                    time.sleep(.1)
                else:raise RuntimeError("Startup timeout")
                if proc.poll() is not None:
                    log.seek(0);raise RuntimeError(log.read())
                yield port
            finally:
                if proc.poll() is None:
                    proc.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
                    try:proc.wait(timeout=20)
                    except subprocess.TimeoutExpired:proc.kill();proc.wait()

def rpc(action,args):return json.dumps({"action":action,"args":args,"wire":2})
cases=[
    ("GET","/api/handshake",WRONG,None),
    ("POST","/api/heartbeat",WRONG,json.dumps({"serverId":"app-a"})),
    ("POST","/api/rpc",WRONG,rpc("get",["missing"])),
    ("POST","/api/rpc",AUTH,rpc("invalid",[])),
    ("POST","/api/rpc",AUTH,rpc("get",{})),
    ("POST","/api/rpc",AUTH,""),
    ("POST","/api/rpc",AUTH,"{broken"),
    ("POST","/api/rpc",AUTH,rpc("rateLimit",["k",{"limit":0,"period":1}])),
    ("GET","/v1/get/k",{},None),
    ("GET","/v1/get/k",WRONG,None),
    ("GET","/v1/invalid",AUTH,None),
    ("GET","/v1/set/k/v",AUTH,None),
    ("PATCH","/v1/get/k",AUTH,None),
    ("PATCH","/v1/kv/k",AUTH,None),
    ("GET","/v1/kv/",AUTH,None),
    ("GET","/v1/kv/k",AUTH,None),
    ("PUT","/v1/kv/k?ttl=0",AUTH,"test"),
    ("POST","/v1/get",AUTH,"{bad"),
    ("POST","/v1/get",AUTH,"{}"),
    ("GET","/v1/get/%ZZ",AUTH,None),
    ("POST","/v1/set",AUTH,b" "*(16*1024*1024+1)),
]
readonly=[
    ("POST","/api/rpc",AUTH,rpc("set",["k",1])),
    ("POST","/v1/set",AUTH,json.dumps(["k",1])),
]
def test():
    for flag,tests in [(False,cases),(True,readonly)]:
        with server("node",flag) as node,server("rust",flag) as rust:
            for case in tests:
                expected=request(node,*case);actual=request(rust,*case)
                assert expected==actual,(case[:2],expected,actual)
    print(f"{len(cases)+len(readonly)} HTTP error responses match Node")
if __name__=="__main__":test()
