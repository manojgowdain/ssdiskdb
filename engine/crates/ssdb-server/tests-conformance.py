"""Run the repository's unmodified conformance suites against a fresh Rust server."""
import os
from pathlib import Path
import runpy
import secrets
import subprocess
import sys
import tempfile

root=Path(__file__).resolve().parents[3]
helpers=runpy.run_path(str(Path(__file__).with_name("tests-resp-transports.py")),run_name="helpers")
server,rpc=helpers["server"],helpers["rpc"]

with tempfile.TemporaryDirectory(prefix="ssdb-conformance-rust-") as folder:
    password=secrets.token_hex(16)
    key,other_key='ssdb_conf'+secrets.token_hex(16),'ssdb_conf'+secrets.token_hex(16)
    ids=["conformance-main","conformance-other"]
    with server(Path(folder)/"db",["--resp-password",password]) as (ports,token):
        for identity,secret in zip(ids,[key,other_key]):
            rpc(ports,token,"UpsertServer",{"address":identity,"apiKey":secret})
        env=dict(os.environ,SSDISKDB_URL=f"ssdiskdb://{key}@127.0.0.1:{ports['http']}/{ids[0]}",
            SSDISKDB_API_KEY=key,SSDISKDB_GRPC_URL=f"ssdiskdb+grpc://{key}@127.0.0.1:{ports['grpc']}/{ids[0]}",
            SSDISKDB_REDIS_URL=f"redis://{ids[0]}:{key}@127.0.0.1:{ports['resp']}",
            SSDISKDB_REDIS_MAIN_URL=f"redis://:{password}@127.0.0.1:{ports['resp']}",
            SSDISKDB_OTHER_URL=f"ssdiskdb://{other_key}@127.0.0.1:{ports['http']}/{ids[1]}",CONFORMANCE_CLIENT="local")
        if len(sys.argv)>1:env["CONFORMANCE_SUITES"]=sys.argv[1]
        subprocess.run(["node",str(root/"conformance/run.mjs")],cwd=root,env=env,check=True)
