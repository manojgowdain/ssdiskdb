"""Stream a valid 1 GiB backup in both directions and check dashboard peak RSS."""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import struct
import subprocess
from urllib.parse import urlsplit

def check(url,cookie,pid):
    header=json.dumps(dict(format="ssdiskdb-backup",formatVersion=1,compression="none",encryption=None)).encode()
    value=base64.b64encode(b'\x00'+b'x'*49151)
    def record(i):
        return b'{"k":"s:key%08d","v":"'%i+value+b'"}\n'
    records=(2**30)//len(record(0))+1
    digest=hashlib.sha256()
    for i in range(records):
        digest.update(record(i))
    length=records*len(record(0))
    trailer=json.dumps(dict(records=records,bodyBytes=length,sha256=digest.hexdigest())).encode()
    start=b'SSDBBAK1'+struct.pack('>I',len(header))+header
    end=trailer+struct.pack('>I',len(trailer))+b'SSDBEND1'
    route='/api/backups/file?name=stream-check.ssdbak'
    conn=http.client.HTTPConnection(urlsplit(url).netloc,timeout=600)
    conn.putrequest('POST',route)
    conn.putheader("Cookie",cookie)
    conn.putheader("Content-Length",len(start)+length+len(end))
    conn.endheaders()
    full=hashlib.sha256()
    def send(block):
        conn.send(block)
        full.update(block)
    send(start)
    for i in range(records):
        send(record(i))
    send(end)
    response=conn.getresponse()
    assert response.status==200,(response.status,response.read())
    response.read()
    conn.request('GET',route,headers={"Cookie":cookie})
    response=conn.getresponse()
    assert response.status==200
    downloaded=hashlib.sha256()
    while block:=response.read(256*1024):
        downloaded.update(block)
    conn.close()
    assert downloaded.digest()==full.digest()
    if os.name=="nt":
        rss=int(subprocess.check_output(["powershell","-NoProfile","-Command",f"(Get-Process -Id {pid}).PeakWorkingSet64"]))
    else:
        rss=int(next(line for line in Path(f"/proc/{pid}/status").read_text().splitlines() if line.startswith("VmHWM:")).split()[1])*1024
    assert rss<100_000_000,rss
    print(f"Round-trip verified: {len(start)+length+len(end)} bytes, dashboard peak RSS {rss} bytes.",flush=True)
