"""Call the private administration part-one RPCs using grpcurl."""
import json
import base64
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile

root=Path(__file__).resolve().parents[3]
target=root/"engine/target"
exe=target/"debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
grpcurl=target/("grpcurl.exe" if os.name=="nt" else "grpcurl")
with tempfile.TemporaryDirectory(prefix="ssdb-admin-check-") as directory:
    data=Path(directory)
    p=subprocess.Popen([str(exe),"--path",str(data),"--host","127.0.0.1","--port","0","--grpc-port","0","--admin-port","0","--cache","32"],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        line=p.stdout.readline()
        print(line.strip(),flush=True)
        address=re.search(r"admin_address=(127\.0\.0\.1:\d+)",line).group(1)
        token=(data/"admin.token").read_text().strip()
        assert len(token)==64
        def call(method,body=None,auth=True,fail=False):
            args=[str(grpcurl),"-plaintext","-import-path",str(root/"proto"),"-proto","ssdiskdb/v1/admin.proto"]
            if auth:args+=["-H","authorization: Bearer "+token]
            args+=["-d",json.dumps(body or {}),address,"ssdiskdb.admin.v1.SSDiskDBAdmin/"+method]
            r=subprocess.run(args,capture_output=True,text=True)
            if fail:
                assert r.returncode!=0,(method,r.stdout)
                return r.stderr
            assert r.returncode==0,(method,r.stderr)
            return json.loads(r.stdout)
        assert "Unauthenticated" in call("Info",auth=False,fail=True)
        assert len(call("Catalog")["operations"])>=112
        for name in ["Info","Health","Usage","Stats","MetricsText","CheckIntegrity","CacheStats","Compact"]:call(name)
        def op(name,args,**kw):return call("CallUnscoped",{"method":name,"argsJson":json.dumps(args),**kw})
        assert json.loads(op("set",["k",1])["resultJson"])==1
        assert json.loads(op("get",["k"])["resultJson"])==1
        assert len(call("KeysPage",{"limit":10})["entries"])==1
        call("CacheWarm",{"keyPrefix":"k","limit":1});call("CacheInvalidate",{"keyPrefix":"k"})
        call("SetReadOnly",{"readOnly":True,"reason":"test"})
        assert "READONLY" in call("CallUnscoped",{"method":"set","argsJson":"[\"x\",1]"},fail=True)
        call("SetReadOnly",{"readOnly":False})
        assert "PermissionDenied" in call("CallUnscoped",{"method":"set","argsJson":"[\"x\",1]","readOnly":True},fail=True)
        assert "requires confirmation" in call("Flush",fail=True)
        call("Flush",{"confirmed":True})
        assert not call("KeysPage",{"limit":10}).get("entries")
        print("All 15 administration part-one RPCs and auth, confirmation, read-only checks passed.")
        op("set",["backup-key",42])
        report=lambda answer:json.loads(answer["json"])
        name=report(call("ManageBackups",{"action":"create","inputJson":"{}"}))["name"]
        downloaded=data/"downloaded.ssdbak"
        downloaded.write_bytes(base64.b64decode(call("DownloadBackup",{"name":name})["data"]))
        subprocess.run(["node","-e","require('./legacy/node-0.x/dist/cjs/core/backup.js').verifyBackup(process.argv[1]).then(r=>{console.log(r);if(!r.ok||!r.contentVerified||r.records!==1)process.exitCode=1})",str(downloaded)],cwd=root,check=True)
        call("UploadBackup",{"name":"uploaded.ssdbak","data":base64.b64encode(downloaded.read_bytes()).decode()})
        assert report(call("VerifyBackupFile",{"path":str(downloaded)}))["ok"]
        assert len(report(call("ManageBackups",{"action":"list"}))["backups"])==2
        call("BackupStatus")
        call("BackupToFile",{"path":str(data/"manual.ssdbak")})
        call("ExportData",{"path":str(data/"export.json")})
        call("ImportData",{"path":str(data/"export.json"),"confirmed":True})
        call("RestoreFromFile",{"path":str(downloaded),"confirmed":True})
        registered=call("UpsertServer",{"address":"test-app"})
        assert registered["apiKey"].startswith("ssdb_")
        assert call("ToggleServerBlocked",{"address":"test-app"})["status"]=="blocked"
        assert call("ReissueServerKey",{"address":"test-app"})["apiKey"]!=registered["apiKey"]
        assert len(call("ListServers")["servers"])==1
        assert call("RemoveServer",{"address":"test-app"})["removed"]
        for method in ["ClientActivity","RateLimitActivity","PubSubChannels","GetListeners"]:call(method)
        call("Publish",{"channel":"test","message":"check"})
        call("Shutdown");p.wait(timeout=20)
        print("Admin part-two download verified by Node, upload, backup and server management, and graceful shutdown passed.")
    finally:
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)
