"""Run React acceptance tests against disposable Go and Rust processes."""
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import urllib.request

root = Path(__file__).resolve().parents[1]
helpers = runpy.run_path(str(root / "engine/crates/ssdb-server/tests-resp-transports.py"))
with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    binary = folder / ("dashboard.exe" if os.name == "nt" else "dashboard")
    subprocess.run(["go", "build", "-o", binary, "./cmd/ssdiskdb-dashboard"], cwd=root / "dashboard", check=True)
    with helpers["server"](folder / "engine") as (ports, _):
        proc = subprocess.Popen([binary, "--port", "0", "--data-dir", folder/"dashboard",
            "--engine-config-db", folder/"absent.sqlite", "--engine-admin", f"127.0.0.1:{ports['admin']}",
            "--engine-token-file", folder/"engine/admin.token"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            token = proc.stdout.readline().split()[-1]
            url = re.search(r'url=(http://[\w.:]+)', proc.stderr.readline())[1]
            def api(path, body, cookie=""):
                request = urllib.request.Request(url+path, json.dumps(body).encode(),
                    {"Content-Type":"application/json", "Cookie":cookie})
                return urllib.request.urlopen(request, timeout=10)
            with api("/api/setup", {"token":token,"username":"tester","password":"test-dashboard-only"}) as response:
                cookie = response.headers["Set-Cookie"].split(";")[0]
            from check_accounts import check
            check(url, cookie)
            if os.environ.get("SSDB_TEST_LARGE_BACKUP"):
                from check_backup import check as check_backup
                check_backup(url,cookie,proc.pid)
            ui = root / "node-sdk/dashboard/ui"
            subprocess.run(["node", "node_modules/vitest/vitest.mjs", "run", "GoBackend.test.tsx"], cwd=ui,
                env=dict(os.environ, SSDB_DASH_TEST_HTTP=url, SSDB_DASH_TEST_COOKIE=cookie), check=True)
        finally:
            proc.terminate()
            proc.wait(timeout=10)
