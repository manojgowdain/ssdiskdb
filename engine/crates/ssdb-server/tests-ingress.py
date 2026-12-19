"""Test direct TLS listeners and one TLS ingress routing REST and HTTP/2 gRPC."""
import os
import sqlite3
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
import signal
root=Path(__file__).resolve().parents[3]
target=root/"engine/target"
exe=target/"debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
proxy=target/("ingress-test.exe" if os.name=="nt" else "ingress-test")
openssl=shutil.which("openssl") or (r"C:\Program Files\Git\usr\bin\openssl.exe" if os.name=="nt" else "openssl")
subprocess.run(["go","build","-o",str(proxy),str(Path(__file__).with_name("ingress.go"))],check=True)
with tempfile.TemporaryDirectory(prefix="ssdb-ingress-") as directory:
    folder=Path(directory);data=folder/"store";data.mkdir()
    shutil.copy(root/"conformance/corpus/sqlite/v0.5-config.sqlite",data/"ssdiskdb-config.sqlite")
    db=sqlite3.connect(data/"ssdiskdb-config.sqlite")
    db.execute("DELETE FROM meta WHERE key LIKE 'backup-manager:%'")
    db.commit();db.close()
    cert=folder/"cert.pem";key=folder/"key.pem"
    subprocess.run([openssl,"req","-x509","-newkey","rsa:2048","-nodes","-keyout",str(key),"-out",str(cert),"-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost","-addext","basicConstraints=critical,CA:FALSE"],check=True,capture_output=True)
    p=subprocess.Popen([str(exe),"--path",str(data),"--host","127.0.0.1","--port","0","--grpc-port","0","--tls-key",str(key),"--tls-cert",str(cert)],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    ingress=None
    try:
        line=p.stdout.readline();print(line.strip(),flush=True)
        http=re.search(r"address=127\.0\.0\.1:(\d+)",line).group(1)
        grpc=re.search(r"grpc_address=127\.0\.0\.1:(\d+)",line).group(1)
        ingress=subprocess.Popen([str(proxy),str(cert),str(key),http,grpc,"443"],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
        address=ingress.stdout.readline().strip()
        assert address=="127.0.0.1:443",address
        subprocess.run([os.environ.get("SSDB_TEST_NODE20","node"),str(Path(__file__).with_name("tests-ingress.cjs")),str(cert),address],check=True)
    finally:
        if ingress is not None:ingress.terminate();ingress.wait(timeout=10)
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)
