"""Run the Bun and Deno runtime data suites on the disposable Rust server."""
import os
import sqlite3
import json
import pathlib
import re
import shutil
import signal
import subprocess
import tempfile
root=pathlib.Path(__file__).resolve().parents[3]
exe=root/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
with tempfile.TemporaryDirectory(prefix="ssdb-runtime-") as folder:
    shutil.copy(root/"conformance/corpus/sqlite/v0.5-config.sqlite",pathlib.Path(folder)/"ssdiskdb-config.sqlite")
    db=sqlite3.connect(pathlib.Path(folder)/"ssdiskdb-config.sqlite")
    db.execute("DELETE FROM meta WHERE key LIKE 'backup-manager:%'")
    db.commit();db.close()
    p=subprocess.Popen([str(exe),"--path",folder,"--host","127.0.0.1","--port","0","--grpc-port","0"],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        line=p.stdout.readline(); print(line.strip(),flush=True)
        http=re.search(r"address=127\.0\.0\.1:(\d+)",line).group(1)
        grpc=re.search(r"grpc_address=127\.0\.0\.1:(\d+)",line).group(1)
        key="ssdb_corpus_app_a_0000000000000001"
        env=dict(os.environ,SSDISKDB_API_KEY=key,SSDISKDB_SERVER_ID="app-a",SSDISKDB_URL=f"ssdiskdb://{key}@127.0.0.1:{http}/app-a",SSDISKDB_GRPC_URL=f"ssdiskdb+grpc://{key}@127.0.0.1:{grpc}/app-a",SSDISKDB_EMBEDDED="0")
        # The published JSR 0.5.0 predates rateLimit and omits its protobuf
        # file. Use the current shipping source without altering the suite.
        imports=json.loads((root/"legacy/node-0.x/deno.json").read_text())["imports"]
        imports["jsr:@manojgowdain/ssdiskdb@0.5.0"]=(root/"legacy/node-0.x/mod.ts").as_uri()
        mapping=pathlib.Path(folder)/"imports.json"
        mapping.write_text(json.dumps({"imports":imports}),encoding="utf8")
        commands=[(["bun","run","run.mjs"],root/"test/bun"),(["deno","run","--import-map",str(mapping),"--allow-net","--allow-env","--allow-read","--allow-write=../results","run.ts"],root/"test/deno")]
        results=[subprocess.run(command,cwd=cwd,env=env).returncode for command,cwd in commands]
        if any(results):raise SystemExit(1)
    finally:
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)

