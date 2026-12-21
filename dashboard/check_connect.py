"""Exercise live Connect and TLS routes against the disposable Go and Rust services."""
from contextlib import ExitStack
import http.client
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.parse import urlsplit


def check(url, cookie, resp_port, engine_dir, dashboard_dir):
    openssl = shutil.which("openssl") or r"C:\Program Files\Git\usr\bin\openssl.exe"

    def request(method, path, body=None, want=200, auth=cookie):
        with ExitStack() as stack:
            conn = http.client.HTTPConnection(urlsplit(url).netloc, timeout=10)
            stack.callback(conn.close)
            headers = {"Cookie": auth}
            if body is not None:
                headers["Content-Type"] = "application/json"
                body = json.dumps(body).encode()
            conn.request(method, path, body, headers)
            response = conn.getresponse()
            data = response.read()
            assert response.status == want, (method, path, response.status, data[:500])
            return json.loads(data)

    request("GET", "/api/connection", want=401, auth="")
    info = request("GET", "/api/connection")
    assert info["canEdit"] is True
    assert info["listeners"]["dashboard"]["port"] > 0
    assert info["listeners"]["grpc"]["port"] > 0
    assert info["listeners"]["resp"]["port"] == resp_port
    assert info["settings"]["https"] == "none"
    assert info["tls"]["active"] is False and info["tls"]["uploaded"] is None

    request("PUT", "/api/connection", {"https": "bad"}, want=400)
    saved = request("PUT", "/api/connection", {
        "domain": "https://db.example.com:8443/prefix",
        "https": "proxy",
        "publicPort": 443,
        "redisHost": "redis.example.com",
        "redisPort": 6380,
        "grpcHost": "grpc.example.com",
    })
    assert saved["settings"] == {
        "domain": "db.example.com",
        "https": "proxy",
        "publicPort": 443,
        "redisHost": "redis.example.com",
        "redisPort": 6380,
        "grpcHost": "grpc.example.com",
    }, saved["settings"]

    # Reset domain to match test cert SAN.
    request("PUT", "/api/connection", {"domain": "db.example.com", "https": "server"})

    with tempfile.TemporaryDirectory() as tmp:
        cert_path = Path(tmp) / "cert.pem"
        key_path = Path(tmp) / "key.pem"
        subprocess.run([
            openssl, "req", "-x509", "-newkey", "ec",
            "-pkeyopt", "ec_paramgen_curve:prime256v1",
            "-nodes", "-days", "2",
            "-subj", "/CN=db.example.com",
            "-addext", "subjectAltName=DNS:db.example.com,IP:127.0.0.1",
            "-keyout", str(key_path),
            "-out", str(cert_path),
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cert_pem = cert_path.read_text()
        key_pem = key_path.read_text()

        # Bad PEM refused before hitting the engine.
        request("POST", "/api/connection/tls", {"cert": "invalid", "key": key_pem}, want=400)
        request("POST", "/api/connection/tls", {
            "cert": cert_pem,
            "key": "-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----",
        }, want=400)

        uploaded = request("POST", "/api/connection/tls", {"cert": cert_pem, "key": key_pem})
        assert uploaded["applied"] == "restart", uploaded
        assert uploaded["tls"]["active"] is False
        assert uploaded["tls"]["restartNeeded"] is True
        assert uploaded["tls"]["coversDomain"] is True
        assert uploaded["tls"]["uploaded"]["selfSigned"] is True
        assert "db.example.com" in uploaded["tls"]["uploaded"]["names"]
        assert (Path(engine_dir) / "admin-tls.json").exists(), "engine admin-tls.json missing"
        assert (Path(dashboard_dir) / "tls" / "cert.pem").exists(), "dashboard tls/cert.pem missing"
        assert (Path(dashboard_dir) / "tls" / "key.pem").exists(), "dashboard tls/key.pem missing"

        removed = request("DELETE", "/api/connection/tls")
        assert removed["tls"]["uploaded"] is None
        assert removed["tls"]["restartNeeded"] is False
        assert not (Path(engine_dir) / "admin-tls.json").exists(), "engine admin-tls.json not deleted"
        assert not (Path(dashboard_dir) / "tls" / "cert.pem").exists(), "dashboard tls/cert.pem not deleted"
        assert not (Path(dashboard_dir) / "tls" / "key.pem").exists(), "dashboard tls/key.pem not deleted"

    # Restore clean default settings for the UI tests.
    request("PUT", "/api/connection", {"https": "none"})
    print("Connect settings, engine admin-tls.json, dashboard tls/ upload and removal verified.", flush=True)
