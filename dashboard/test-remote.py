from pathlib import Path
import runpy,tempfile,os,subprocess
root=Path(__file__).resolve().parent.parent
h=runpy.run_path(str(root/"engine/crates/ssdb-server/tests-resp-transports.py"))
with tempfile.TemporaryDirectory() as d,h["server"](Path(d)/"remote") as (ports,token):
    for name in ["dash-one","dash-two"]:
        h["rpc"](ports,token,"UpsertServer",{"address":name,"apiKey":"test-"+name})
    h["rpc"](ports,"test-dash-two","Call",{"method":"set","argsJson":'["sibling-secret",true]'},identity="dash-two")
    env=dict(os.environ,SSDB_DASH_TEST_URI=f"ssdiskdb://test-dash-one@127.0.0.1:{ports['http']}/dash-one")
    subprocess.run(["go","test","./internal/server","-count=1","-run","TestRemoteEngine","-v"],cwd=root/"dashboard",env=env,check=True)
    subprocess.run(["go","test","./internal/engine","-count=1","-v"],cwd=root/"dashboard",env=dict(env,SSDB_TEST_ADMIN_ADDR=f"127.0.0.1:{ports['admin']}",SSDB_TEST_ADMIN_TOKEN_FILE=str(Path(d)/"remote/admin.token")),check=True)
