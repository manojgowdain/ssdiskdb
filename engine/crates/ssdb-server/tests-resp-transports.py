"""Run native Bun Redis, three transports, TLS and mutual TLS on throwaway stores."""
import contextlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import tempfile

root=Path(__file__).resolve().parents[3]
target=root/"engine/target"
exe=target/"debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
grpcurl=target/("grpcurl.exe" if os.name=="nt" else "grpcurl")
openssl=shutil.which("openssl") or r"C:\Program Files\Git\usr\bin\openssl.exe"

@contextlib.contextmanager
def server(folder, extra=()):
    # Startup addresses are parsed below. Ask tracing for plain logs on every OS.
    process=subprocess.Popen([str(exe),"--path",str(folder),"--host","127.0.0.1","--port","0","--grpc-port","0","--admin-port","0","--resp-port","0",*map(str,extra)],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,env=dict(os.environ,NO_COLOR="1"),creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        line=process.stdout.readline();print(line.strip(),flush=True)
        ports={k:int(re.search(pattern,line)[1]) for k,pattern in {
            "http":r"address=127\.0\.0\.1:(\d+)","grpc":r"grpc_address=127\.0\.0\.1:(\d+)","admin":r"admin_address=127\.0\.0\.1:(\d+)","resp":r"resp_address=Some\(127\.0\.0\.1:(\d+)\)"}.items()}
        yield ports,(folder/"admin.token").read_text().strip()
    finally:
        if process.poll() is None:
            process.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            process.communicate(timeout=20)
        assert process.returncode==0

def rpc(ports,token,method,body=None,identity=None):
    admin=identity is None
    proto="admin" if admin else "data"
    addr="admin" if admin else "grpc"
    service="ssdiskdb.admin.v1.SSDiskDBAdmin" if admin else "ssdiskdb.v1.SSDiskDB"
    headers=["-H","authorization: Bearer "+token]
    if not admin:headers+=["-H","x-ssdiskdb-server-id: "+identity]
    return json.loads(subprocess.check_output([str(grpcurl),"-plaintext","-import-path",str(root/"proto"),"-proto",f"ssdiskdb/v1/{proto}.proto",*headers,"-d",json.dumps(body or {}),f"127.0.0.1:{ports[addr]}",service+"/"+method],text=True))

def redis(sock,*args):
    payload=b"*"+str(len(args)).encode()+b"\r\n"
    for a in args:
        b=a.encode();payload+=b"$"+str(len(b)).encode()+b"\r\n"+b+b"\r\n"
    sock.sendall(payload)
    f=sock.makefile("rb")
    try:
        line=f.readline()
        if line.startswith(b"$") and line!=b"$-1\r\n":return f.read(int(line[1:-2]))+f.read(2)
        return line
    finally:f.close()

if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="ssdb-resp-transports-") as directory:
        folder=Path(directory)
        with server(folder/"plain") as (ports,token):
            keys=[secrets.token_hex(16) for _ in range(2)]
            ids=["transport-a","transport-b"]
            for key,identity in zip(keys,ids):
                rpc(ports,token,"UpsertServer",{"address":identity,"apiKey":key})
            def rest(method,path,body=None,i=0):
                c=http.client.HTTPConnection("127.0.0.1",ports["http"])
                try:
                    c.request(method,path,None if body is None else json.dumps(body),{"X-API-Key":keys[i],"X-Server-Id":ids[i],"Content-Type":"application/json"})
                    res=c.getresponse();assert res.status==200
                    return json.loads(res.read())
                finally:c.close()
            def call(method,args,i=0):
                return json.loads(rpc(ports,keys[i],"Call",{"method":method,"argsJson":json.dumps(args)},identity=ids[i])["resultJson"])
            with socket.create_connection(("127.0.0.1",ports["resp"])) as sock:
                assert redis(sock,"AUTH",ids[0],keys[0])==b"+OK\r\n"
                assert redis(sock,"SET","shared","redis")==b"+OK\r\n"
                assert rest("GET","/v1/get/shared")["result"]=="redis"
                assert call("get",["shared"])=="redis"
                call("set",["shared","grpc"])
                assert redis(sock,"GET","shared")==b"grpc\r\n"
                assert rest("POST","/v1/set",["shared","rest"])["result"]==1
                assert redis(sock,"GET","shared")==b"rest\r\n"
                assert call("get",["shared"])=="rest"
                assert call("get",["shared"],1)=={"$ssdb":"undefined"}
            with socket.create_connection(("127.0.0.1",ports["resp"])) as other:
                assert redis(other,"AUTH",ids[1],keys[1])==b"+OK\r\n"
                assert redis(other,"GET","shared")==b"$-1\r\n"
            subprocess.run(["bun",str(root/"legacy/node-0.x/tests/runtimes/bun-redis.ts"),f"redis://{ids[0]}:{keys[0]}@127.0.0.1:{ports['resp']}"],check=True)
            assert call("get",["greeting"])=="hello"
            print("Bun RedisClient and REST/gRPC/RESP isolation passed.")
        def run(*args):subprocess.run([openssl,*map(str,args)],check=True,capture_output=True)
        ca=folder/"ca.crt";cakey=folder/"ca.key"
        run("req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=SSDB test CA","-keyout",cakey,"-out",ca,"-addext","basicConstraints=critical,CA:TRUE","-addext","keyUsage=critical,keyCertSign,cRLSign")
        def sign(name,extensions):
            cert=folder/(name+".crt");key=folder/(name+".key");csr=folder/(name+".csr");ext=folder/(name+".ext")
            ext.write_text("basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nauthorityKeyIdentifier=keyid\nsubjectKeyIdentifier=hash\n"+extensions)
            run("req","-newkey","rsa:2048","-nodes","-subj",f"/CN={name}","-keyout",key,"-out",csr)
            run("x509","-req","-in",csr,"-CA",ca,"-CAkey",cakey,"-CAcreateserial","-days","1","-extfile",ext,"-out",cert)
            return cert,key
        cert,key=sign("localhost","subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
        client_cert,client_key=sign("test-client","extendedKeyUsage=clientAuth\n")
        for mutual in (False,True):
            args=["--resp-cert",cert,"--resp-key",key,"--resp-password","local-test-password"]
            if mutual:args+=["--resp-ca",ca]
            with server(folder/("mtls" if mutual else "tls"),args) as (ports,_):
                context=ssl.create_default_context(cafile=str(ca))
                if mutual:
                    try:
                        with context.wrap_socket(socket.create_connection(("127.0.0.1",ports["resp"])),server_hostname="localhost") as unauth:
                            assert redis(unauth,"PING")!=b"+PONG\r\n"
                    except (ssl.SSLError,ConnectionError):pass
                    context.load_cert_chain(client_cert,client_key)
                with context.wrap_socket(socket.create_connection(("127.0.0.1",ports["resp"])),server_hostname="localhost") as conn:
                    assert redis(conn,"AUTH","local-test-password")==b"+OK\r\n"
                    assert redis(conn,"PING")==b"+PONG\r\n"
                print("RESP "+("mTLS" if mutual else "TLS")+" passed.")

