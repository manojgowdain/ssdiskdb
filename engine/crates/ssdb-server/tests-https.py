"""Engine equivalents of the HTTPS scenarios in the 0.5 Node suite."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sqlite3
import ssl
import subprocess
import tempfile

root=Path(__file__).resolve().parents[3]
exe=root/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
openssl=shutil.which("openssl") or (r"C:\Program Files\Git\usr\bin\openssl.exe" if os.name=="nt" else "openssl")
with tempfile.TemporaryDirectory(prefix="ssdb-https-") as directory:
    folder=Path(directory)
    key=folder/"server.key";cert=folder/"server.crt";data=folder/"db"
    subprocess.run([openssl,"req","-x509","-newkey","rsa:2048","-nodes","-keyout",str(key),"-out",str(cert),"-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost"],check=True,capture_output=True)
    half=subprocess.run([str(exe),"--path",str(data),"--tls-key",str(key)],capture_output=True,text=True)
    assert half.returncode!=0 and "requires both --tls-key and --tls-cert" in half.stderr
    data.mkdir(exist_ok=True)
    shutil.copyfile(root/"conformance/corpus/sqlite/v0.5-config.sqlite",data/"ssdiskdb-config.sqlite")
    with contextlib.closing(sqlite3.connect(data/"ssdiskdb-config.sqlite")) as db:
        db.execute("INSERT INTO servers VALUES ('tls-app','tls-app-key-1','allowed',1)");db.commit()
    p=subprocess.Popen([str(exe),"--path",str(data),"--host","127.0.0.1","--port","0","--tls-key",str(key),"--tls-cert",str(cert)],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        line=next(line for line in p.stdout if "SSDiskDB engine started" in line);print(line.strip());assert 'protocol="https"' in line
        port=int(re.search(r"127\.0\.0\.1:(\d+)",line).group(1))
        context=ssl.create_default_context(cafile=str(cert))
        auth={"X-Server-Id":"tls-app","X-API-Key":"tls-app-key-1"}
        def request(method,path,body=None,headers=None,context=context):
            c=http.client.HTTPSConnection("127.0.0.1",port,context=context,timeout=5)
            try:
                c.request(method,path,body,headers or {});r=c.getresponse();return r.status,json.loads(r.read())
            finally:c.close()
        assert request("GET","/health")[0]==200
        assert request("GET","/api/handshake",headers=auth)[0]==200
        assert request("POST","/api/rpc",json.dumps({"action":"set","args":["over-tls","yes"],"wire":2}),auth)==(200,{"result":1})
        assert request("GET","/v1/get/over-tls",headers=auth)==(200,{"result":"yes"})
        try:request("GET","/health",context=ssl.create_default_context())
        except ssl.SSLCertVerificationError:pass
        else:raise AssertionError("Untrusted certificate was accepted")
        print("HTTPS health, auth, RPC, REST, trust validation and partial configuration passed")
    finally:
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)
