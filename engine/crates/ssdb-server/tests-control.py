"""Verify the shipping Node CLI against a disposable Rust database."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import tempfile

root=Path(__file__).resolve().parents[3]
exe=root/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
node=os.environ.get("SSDB_TEST_NODE20","node")
cli=root/"legacy/node-0.x/dist/cjs/cli/index.js"
with tempfile.TemporaryDirectory(prefix="ssdb-control-") as folder:
    p=subprocess.Popen([str(exe),"--path",folder,"--port","0","--grpc-port","0","--admin-port","0"],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        print(p.stdout.readline().strip())
        def command(*args):
            r=subprocess.run([node,str(cli),*args,"--path",folder],capture_output=True,text=True,cwd=root)
            assert r.returncode==0,(args,r.stdout,r.stderr)
            return r.stdout.strip()
        def endpoint():
            with contextlib.closing(sqlite3.connect(Path(folder)/"ssdiskdb-config.sqlite")) as db:
                return db.execute("SELECT host,port,token FROM control_endpoint").fetchone()
        host,port,token=endpoint()
        conn=http.client.HTTPConnection(host,port)
        try:
            conn.request("POST","/call",json.dumps({"method":"get","args":["k"]}),{"Content-Type":"application/json"})
            response=conn.getresponse();assert response.status==403;response.read()
        finally:conn.close()
        command("db","call","set",json.dumps(["k","phase-six"]))
        result=command("db","call","get",json.dumps(["k"]))
        assert "phase-six" in result,result
        print("Node CLI db call get:",result)
        command("health")
    finally:
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)
    assert endpoint() is None
    print("Control token enforced; endpoint removed on graceful shutdown.")
