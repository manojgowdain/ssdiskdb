"""A real SSDiskDB 0.5 service, upgraded to 1.0 by the installer, and back (steps 14.3 and 14.4).

  python deploy/install/test_upgrade.py --releases http://127.0.0.1:18090 --older 1.0.0-older --newer 1.0.0-dev

0.5 (npm) runs in the background with an app, a value and an admin account. The installer with
--service upgrades it; everything must still be there. Then: a newer release, rollback, uninstall,
and 0.5 again. Linux (systemd, with sudo), macOS (launchd) and Windows (Task Scheduler).

It installs services on this computer, so it needs one without SSDiskDB: a CI runner, or --here.
On Windows everything stays in a temporary folder. The release server is test-install's.
"""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

options = argparse.ArgumentParser()
options.add_argument("--releases", required=True)
options.add_argument("--older", required=True)
options.add_argument("--newer", required=True)
options.add_argument("--here", action="store_true", help="this computer may be used")
options = options.parse_args()
if not (options.here or os.environ.get("CI")):
    sys.exit(__doc__)

windows, linux = os.name == "nt", sys.platform == "linux"
here = Path(__file__).resolve().parent
work = Path(tempfile.mkdtemp(prefix="ssdb-upgrade-"))
old_home = work / "old" if windows else Path.home() / ".ssdiskdb"
if (Path.home() / ".ssdiskdb").exists() or Path("/var/lib/ssdiskdb").exists():
    sys.exit("this computer already has SSDiskDB: use another one")
env = {**os.environ, "SSDISKDB_RELEASE_URL": options.releases, "NO_COLOR": "1"}
if windows:
    env.update(SSDISKDB_HOME=str(old_home), SSDISKDB_SERVICE_HOME=str(work / "service"),
               SSDISKDB_INSTALL_ROOT=str(work / "root"), SSDISKDB_NO_PATH="1")
    program = work / "root" / "current" / "bin" / "ssdiskdb.exe"
else:
    program = Path("/usr/local/bin/ssdiskdb") if linux else Path.home() / ".local/bin/ssdiskdb"
root = ["sudo"] if linux else []
app, key = "upgrade-app", "ssdb_" + secrets.token_hex(20)
admin = {"username": "upgrade-admin", "password": secrets.token_urlsafe(18)}


def run(*command, ok=True):
    # Files, not pipes: a background service keeps a pipe open after the command has ended.
    with tempfile.TemporaryFile() as output:
        code = subprocess.run([str(part) for part in command], env=env, stdin=subprocess.DEVNULL,
                              stdout=output, stderr=output, timeout=240).returncode
        output.seek(0)
        text = output.read().decode("utf-8", "replace")
    if ok and code:
        raise SystemExit(f"FAIL {Path(str(command[0])).name}: exit {code}\n{text}")
    return text


def old(*args):
    return run("node", work / "npm" / "node_modules/@manojgowdain/ssdiskdb/dist/cjs/cli/index.js", *args)


def new(*args):
    return run(*root, program, *args)


def install(version=""):
    if windows:
        file = str(here / "install.ps1")
        return run("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, "-Service",
                   *(("-Version", version) if version else ()))
    sudo = ["sudo", "env", f"SSDISKDB_RELEASE_URL={options.releases}"] if linux else []
    return run(*sudo, "sh", here / "install.sh", "--service", *(("--version", version) if version else ()))


def call(port, path, body=None, headers=None):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", None if body is None else json.dumps(body).encode(),
                                     {"Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=10) as reply:
            return reply.status, reply.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()
    except OSError as error:
        return 0, str(error)


def data(operation, *args):
    return call(8971, f"/v1/{operation}", list(args), {"X-Server-Id": app, "X-API-Key": key})


def check(what, passed, detail=""):
    print("PASS" if passed else "FAIL", what, "" if passed else detail, flush=True)
    if not passed:
        raise SystemExit(1)


def has(what, name, value):
    for _ in range(60):
        status, text = data("get", name)
        if status == 200:
            break
        time.sleep(0.5)
    check(what, status == 200 and value in text, f"{status} {text}")


def release_that_runs():
    pid = run("systemctl", "show", "ssdiskdb-server.service", "--property=MainPID", "--value").strip()
    return run("sudo", "readlink", f"/proc/{pid}/exe")


installed = old_installed = False
try:
    run(shutil.which("npm"), "install", "--prefix", work / "npm", "--no-audit", "--no-fund", "@manojgowdain/ssdiskdb@0.5")
    old_installed = True
    old("service", "install")
    old("server", "add", app, key)
    old("credentials", "--username", admin["username"], "--password", admin["password"])
    check("0.5 stores a value", data("set", "from:old", "kept-0.5")[0] == 200)
    has("0.5 runs as a service", "from:old", "kept-0.5")

    installed = True
    text = install(options.older)
    check("the installer finds 0.5 and copies its data", "Copied its data to" in text, text)
    backup = list((old_home / "backups").glob("pre-1.0-*/CURRENT"))
    check("the backup is complete", len(backup) == 1, str(backup))
    check("1.0 is installed", options.older in new("--version"))
    has("1.0 has the data of 0.5, with the same app and key", "from:old", "kept-0.5")
    status, text = call(8970, "/api/login", admin)
    check("the admin account of 0.5 signs in", status == 200, text)
    check("the 0.5 service is gone, so it cannot take the ports back", not (old_home / "services/ssdiskdb.json").exists())
    check("1.0 stores a value", data("set", "from:new", "kept-1.0")[0] == 200)

    text = install()
    check("the installer upgrades to the latest release", f"Installed SSDiskDB {options.newer}" in text, text)
    check("0.5 is not copied again", "Copied" not in text, text)
    has("the upgrade keeps the data", "from:new", "kept-1.0")
    if linux:
        check("the newer engine is the one that runs", f"/{options.newer}/" in release_that_runs(), release_that_runs())
    if not windows:
        new("self", "rollback")
        new("service", "stop")
        new("service", "start")
        has("the rollback keeps the data", "from:new", "kept-1.0")
    if linux:
        check("the older engine is the one that runs", f"/{options.older}/" in release_that_runs(), release_that_runs())

    if linux:
        new("self", "uninstall", "--yes")
    else:
        new("service", "uninstall")
    installed = False
    check("1.0 has stopped", data("get", "from:old")[0] == 0)
    old("service", "install", "--path", old_home / "data")
    has("0.5 runs again with its data", "from:old", "kept-0.5")
    print("all passed")
finally:
    if installed and Path(program).exists():
        run(*root, program, "service", "uninstall", ok=False)
    if old_installed:
        run("node", work / "npm" / "node_modules/@manojgowdain/ssdiskdb/dist/cjs/cli/index.js", "service", "uninstall", ok=False)
    shutil.rmtree(work, ignore_errors=True)
