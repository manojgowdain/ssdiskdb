"""Exercise RESP framing and connection control against the Rust listener."""
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import tempfile

root=Path(__file__).resolve().parents[3]
exe=root/"engine/target/debug"/("ssdiskdb-server.exe" if os.name=="nt" else "ssdiskdb-server")
with tempfile.TemporaryDirectory(prefix="ssdb-resp-") as folder:
    p=subprocess.Popen([str(exe),"--path",folder,"--port","0","--grpc-port","0","--admin-port","0","--resp-port","0"],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name=="nt" else 0)
    try:
        line=p.stdout.readline()
        print(line.strip())
        port=int(re.search(r"resp_address=Some\(127\.0\.0\.1:(\d+)\)",line).group(1))
        with socket.create_connection(("127.0.0.1",port),timeout=5) as sock:
            stream=sock.makefile("rb")
            sock.sendall(b"PING\r\n")
            assert stream.readline()==b"+PONG\r\n"
            sock.sendall(b"*2\r\n$5\r\nHEL")
            sock.sendall(b"LO\r\n$1\r\n3\r\n")
            assert stream.readline()==b"%7\r\n"
            reply={}
            def read():
                line=stream.readline()
                tag=line[:1];value=line[1:-2]
                if tag==b"$":
                    size=int(value);data=stream.read(size);assert stream.read(2)==b"\r\n";return data
                if tag==b":":return int(value)
                if tag==b"*":return [read() for _ in range(int(value))]
                return value
            for _ in range(7):
                key=read();reply[key]=read()
            assert reply[b"proto"]==3 and reply[b"server"]==b"ssdiskdb"
            sock.sendall(b"CLIENT SETNAME worker\r\nCLIENT GETNAME\r\nPING\r\n")
            assert stream.readline()==b"+OK\r\n" and read()==b"worker" and stream.readline()==b"+PONG\r\n"
        subprocess.run(["node","-e","const {createClient}=require('redis'); (async()=>{for(const RESP of [2,3]){const r=createClient({url:'redis://127.0.0.1:'+process.argv[1],RESP,socket:{reconnectStrategy:false}});await r.connect();if(await r.ping()!=='PONG')throw Error('PING');r.destroy();}console.log('Node redis client RESP2 and RESP3 passed')})().catch(e=>{console.error(e);process.exit(1)})",str(port)],cwd=root/"node-sdk",check=True)
        redis_cli=os.environ.get("SSDB_TEST_REDIS_CLI")
        if redis_cli:
            output=subprocess.check_output([redis_cli,"-h","127.0.0.1","-p",str(port),"PING"],text=True)
            assert output.strip()=="PONG",output
            output=subprocess.check_output([redis_cli,"-h","127.0.0.1","-p",str(port),"HELLO","3"],text=True)
            assert "ssdiskdb" in output and "proto" in output,output
            print("redis-cli PING and HELLO 3 passed")
        if os.environ.get("SSDB_TEST_RESP_DATA"):
            subprocess.run(["node",str(Path(__file__).with_name("tests-resp-data.cjs")),str(port)],check=True)
        print("RESP PING, fragmented HELLO 3, pipelining and CLIENT passed")
    finally:
        if p.poll() is None:
            p.send_signal(signal.CTRL_BREAK_EVENT if os.name=="nt" else signal.SIGTERM)
            p.communicate(timeout=20)
