"""Stream a valid 1 GiB backup in both directions and check dashboard peak RSS."""
import base64
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import struct
import subprocess
import threading
from urllib.parse import urlsplit

def check_routes(url, cookie):
    """Exercise management, local files and remote downloads with a disposable object store."""
    def request(method, route, data=None, want=200):
        conn = http.client.HTTPConnection(urlsplit(url).netloc, timeout=30)
        try:
            headers = {"Cookie": cookie}
            if isinstance(data, dict):
                data = json.dumps(data).encode()
                headers["Content-Type"] = "application/json"
            conn.request(method, route, body=data, headers=headers)
            resp = conn.getresponse()
            body = resp.read()
            assert resp.status == want, (route, resp.status, body[:500])
            return body, dict(resp.getheaders())
        finally:
            conn.close()

    def action(action_name, **options):
        body, _ = request("POST", "/api/backups", {"action": action_name, **options})
        return json.loads(body)["result"]

    def places(name):
        body, _ = request("GET", "/api/backups")
        return next((item["places"] for item in json.loads(body)["backups"]
                     if item["name"] == name), [])

    created = action("create", compress=False)["name"]
    route = "/api/backups/file?name=" + created
    backup, headers = request("GET", route)
    assert backup.startswith(b"SSDBBAK1") and backup.endswith(b"SSDBEND1")
    assert headers["Content-Type"] == "application/octet-stream"
    assert "attachment" in headers["Content-Disposition"]
    assert places(created) == ["local"]
    imported = "/api/backups/file?name=imported.ssdbak"
    request("POST", imported, backup)
    request("POST", imported, backup, want=409)
    assert request("GET", imported)[0] == backup
    request("POST", "/api/backups/file?name=bad.ssdbak", b"incomplete", want=400)
    request("GET", "/api/backups/file?name=bad.ssdbak", want=404)
    request("GET", "/api/backups/file?name=../escape.ssdbak", want=400)
    request("GET", imported + "&place=wrong", want=400)

    objects = {"remote-only.ssdbak": backup, "imported.ssdbak": backup}
    # A loopback-only S3 protocol fixture for probe, listing, and download.
    # The engine's SigV4 implementation is tested separately against MinIO.
    class ObjectStore(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass
        def answer(self, content=b"", status=200):
            self.send_response(status)
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        def name(self):
            return urlsplit(self.path).path.removeprefix("/test-bucket/")
        def do_PUT(self):
            objects[self.name()] = self.rfile.read(int(self.headers["Content-Length"]))
            self.answer()
        def do_DELETE(self):
            objects.pop(self.name(), None)
            self.answer(status=204)
        def do_GET(self):
            if urlsplit(self.path).query:
                contents = "".join(
                    f"<Contents><Key>{name}</Key><Size>{len(data)}</Size>"
                    "<LastModified>2026-12-21T00:00:00Z</LastModified></Contents>"
                    for name, data in objects.items()
                )
                self.answer(("<ListBucketResult><IsTruncated>false</IsTruncated>"
                             + contents + "</ListBucketResult>").encode())
            elif self.name() in objects:
                self.answer(objects[self.name()])
            else:
                self.answer(status=404)

    with ThreadingHTTPServer(("127.0.0.1", 0), ObjectStore) as mock:
        thread = threading.Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            action("connect", storage={"endpoint": f"http://127.0.0.1:{mock.server_port}",
                "region": "us-east-1", "bucket": "test-bucket", "prefix": "",
                "accessKeyId": "test-id", "secretAccessKey": "test-secret"})
            assert places("remote-only.ssdbak") == ["remote"]
            remote = "/api/backups/file?name=remote-only.ssdbak"
            assert request("GET", remote + "&place=remote")[0] == backup
            assert places("remote-only.ssdbak") == ["remote"], "Download must not create a local copy"
            request("GET", remote, want=404)
            assert request("GET", imported + "&place=remote")[0] == backup
            assert request("GET", imported)[0] == backup
            action("disconnect")
        finally:
            mock.shutdown()
            thread.join()
    action("delete", name=created, place="local")
    action("delete", name="imported.ssdbak", place="local")
    assert not places(created) and not places("imported.ssdbak")
    print("Backup management, local and remote files, invalid uploads and conflicts verified.", flush=True)

def peak_rss(pid):
    if os.name=="nt":
        return int(subprocess.check_output(["powershell","-NoProfile","-Command",f"(Get-Process -Id {pid}).PeakWorkingSet64"]))
    return int(next(line for line in Path(f"/proc/{pid}/status").read_text().splitlines() if line.startswith("VmHWM:")).split()[1])*1024

def check(url,cookie,pid):
    baseline = peak_rss(pid)
    print(f"Dashboard peak RSS before transfer: {baseline} bytes.", flush=True)
    header=json.dumps(dict(format="ssdiskdb-backup",formatVersion=1,compression="none",encryption=None)).encode()
    value=base64.b64encode(b'\x00\x01'+b'x'*49150)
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
    rss=peak_rss(pid)
    assert rss<100_000_000,rss
    print(f"Round-trip verified: {len(start)+length+len(end)} bytes, dashboard peak RSS {rss} bytes.",flush=True)
    conn=http.client.HTTPConnection(urlsplit(url).netloc,timeout=30)
    conn.request("POST","/api/backups",json.dumps({"action":"delete","name":"stream-check.ssdbak","place":"local"}),
                 {"Cookie":cookie,"Content-Type":"application/json"})
    response=conn.getresponse()
    assert response.status==200,(response.status,response.read())
    response.read()
    conn.close()
