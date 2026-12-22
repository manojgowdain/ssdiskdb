"""Run React acceptance tests against disposable Go and Rust processes."""
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys
import tempfile
import urllib.request

sys.dont_write_bytecode = True
root = Path(__file__).resolve().parents[1]
helpers = runpy.run_path(str(root / "engine/crates/ssdb-server/tests-resp-transports.py"))
with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    # Keep the executable distinct from the dashboard SQLite data directory.
    binary = folder / ("ssdiskdb-dashboard.exe" if os.name == "nt" else "ssdiskdb-dashboard")
    subprocess.run(["go", "build", "-o", binary, "./cmd/ssdiskdb-dashboard"], cwd=root / "dashboard", check=True)
    with helpers["server"](folder / "engine") as (ports, _):
        proc = subprocess.Popen([binary, "--port", "0", "--data-dir", folder/"dashboard",
            "--engine-config-db", folder/"absent.sqlite", "--engine-admin", f"127.0.0.1:{ports['admin']}",
            "--engine-token-file", folder/"engine/admin.token"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            setup_line = proc.stdout.readline()
            if not setup_line.strip():
                raise RuntimeError(f"Dashboard did not emit a setup token: {proc.stderr.read()}")
            token = setup_line.split()[-1]
            for line in proc.stderr:
                match = re.search(r'url=(http://[\w.:]+)', line)
                if match:
                    url = match[1]
                    break
            else:
                raise RuntimeError("Dashboard did not report its HTTP listener")
            def api(path, body, cookie=""):
                request = urllib.request.Request(url+path, json.dumps(body).encode(),
                    {"Content-Type":"application/json", "Cookie":cookie})
                return urllib.request.urlopen(request, timeout=10)
            with api("/api/setup", {"token":token,"username":"tester","password":"test-dashboard-only"}) as response:
                cookie = response.headers["Set-Cookie"].split(";")[0]
            if os.environ.get("SSDB_TEST_LARGE_BACKUP"):
                # Measure the backup in a fresh dashboard after authentication,
                # before separate account-creation and password-hashing tests.
                from check_backup import check as check_backup
                check_backup(url,cookie,proc.pid)
            else:
                from check_accounts import check
                check(url, cookie)
                from check_backup import check_routes
                check_routes(url, cookie)
                from check_pubsub import check as check_pubsub
                check_pubsub(url, cookie, ports["resp"])
                from check_connect import check as check_connect
                check_connect(url, cookie, ports["resp"], folder / "engine", folder / "dashboard")
                ui = root / "dashboard/web"
                subprocess.run(["node", "node_modules/vitest/vitest.mjs", "run", "--pool=threads", "--maxWorkers=1", "GoBackend.test.tsx"], cwd=ui,
                    env=dict(os.environ, SSDB_DASH_TEST_HTTP=url, SSDB_DASH_TEST_COOKIE=cookie), check=True)
        finally:
            proc.terminate()
            proc.wait(timeout=10)
