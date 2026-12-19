"""Run Node's remote gRPC scenarios against the Rust engine in a temporary folder."""
import os
import sqlite3
import re
from pathlib import Path
import shutil
import subprocess
import tempfile
import signal

root=Path(__file__).resolve().parents[3]
exe=root/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
with tempfile.TemporaryDirectory(prefix="ssdb-grpc-") as folder:
    shutil.copy(root/"conformance/corpus/sqlite/v0.5-config.sqlite",Path(folder)/"ssdiskdb-config.sqlite")
    db=sqlite3.connect(Path(folder)/"ssdiskdb-config.sqlite")
    db.execute("DELETE FROM meta WHERE key LIKE 'backup-manager:%'")
    db.commit();db.close()
    p=subprocess.Popen([str(exe),"--path",folder,"--host","127.0.0.1","--port","0","--grpc-port","0"],
        stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        line=p.stdout.readline();print(line.strip())
        address=re.search(r"grpc_address=(127\.0\.0\.1:\d+)",line).group(1)
        env=dict(os.environ,SSDB_TEST_GRPC=address)
        result=subprocess.run([os.environ.get("SSDB_TEST_NODE20","node"),str(Path(__file__).with_name("tests-grpc.cjs"))],env=env)
        if result.returncode:raise SystemExit(result.returncode)
    finally:
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)
