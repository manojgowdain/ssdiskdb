"""Exercise the real Windows sign-in task or macOS launchd service in a test home."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request


def test(bundle, daemon):
    if sys.platform not in ("darwin", "win32"):
        raise RuntimeError("run this check on a macOS or Windows host")
    if daemon and (sys.platform != "darwin" or os.geteuid() != 0):
        raise RuntimeError("the LaunchDaemon check requires sudo on macOS")
    executable = bundle / ("ssdiskdb.exe" if sys.platform == "win32" else "ssdiskdb")
    with tempfile.TemporaryDirectory(prefix="ssdb-native-service-") as temp:
        if daemon:
            # The non-root daemon account must be able to traverse the test parent.
            os.chmod(temp, 0o755)
        home = Path(temp) / "service home"
        with contextlib.ExitStack() as stack:
            ports = []
            for _ in range(4):
                listener = stack.enter_context(socket.socket())
                listener.bind(("127.0.0.1", 0))
                ports.append(listener.getsockname()[1])
        engine_port, grpc_port, admin_port, dashboard_port = ports
        env = dict(os.environ, SSDISKDB_SERVICE_HOME=str(home), SSDISKDB_PORT=str(engine_port),
                   SSDISKDB_GRPC_PORT=str(grpc_port), SSDISKDB_ADMIN_PORT=str(admin_port),
                   SSDISKDB_DASHBOARD_PORT=str(dashboard_port))

        def cli(action, check=True):
            result = subprocess.run([str(executable), "service", action], env=env,
                                    text=True, capture_output=True, timeout=90)
            if check and result.returncode:
                # Task/dashboard logs can contain a one-time setup token.
                safe = re.sub(r"(token[:=]\s*)\S+", r"\1[redacted]", result.stdout + result.stderr, flags=re.I)
                raise RuntimeError(f"service {action} failed: {safe}")
            return result

        url = f"http://127.0.0.1:{dashboard_port}"
        identifier = hashlib.sha256((str(home).lower() if sys.platform == "win32" else str(home)).encode()).hexdigest()[:12]
        plists = []
        if sys.platform == "darwin":
            directory = Path("/Library/LaunchDaemons") if daemon else Path.home() / "Library" / "LaunchAgents"
            plists = [directory / f"com.ssdiskdb.{identifier}.{role}.plist" for role in ("server", "dashboard")]

        def request(path, data=None):
            body = None if data is None else json.dumps(data).encode()
            req = urllib.request.Request(url + path, body, {"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as response:
                return json.load(response)

        def healthy():
            assert request("/healthz")["status"] == "ok"
            with urllib.request.urlopen(f"http://127.0.0.1:{engine_port}/health", timeout=5) as response:
                assert json.load(response)["status"] == "ok"

        def stopped():
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                with socket.socket() as server, socket.socket() as dashboard:
                    if server.connect_ex(("127.0.0.1", engine_port)) and dashboard.connect_ex(("127.0.0.1", dashboard_port)):
                        return
                time.sleep(0.2)
            raise RuntimeError("service listeners remained open after stop")

        try:
            cli("install")
            healthy()
            cli("status")
            for plist in plists:
                subprocess.run(["plutil", "-lint", str(plist)], check=True)
                with plist.open("rb") as f:
                    document = plistlib.load(f)
                assert document["RunAtLoad"] is True
                if daemon:
                    assert document["UserName"] == os.environ.get("SSDISKDB_SERVICE_USER", os.environ.get("SUDO_USER"))
            logs = cli("logs").stdout
            token = re.search(r"Dashboard setup token:\s*(\S+)", logs).group(1)
            credentials = {"username": "native-service-test", "password": "disposable-native-test-only"}
            assert request("/api/setup", dict(credentials, token=token))["role"] == "admin"
            admin_token = (home / "data" / "admin.token").read_bytes()
            cli("stop")
            stopped()
            cli("start")
            healthy()
            assert request("/api/login", credentials)["role"] == "admin"
            cli("install")  # idempotent while the service runs
            cli("uninstall")
            stopped()
            assert (home / "data" / "admin.token").read_bytes() == admin_token
            assert (home / "dashboard" / "dashboard.sqlite").is_file()
            assert not (home / "native-service.json").exists()
            if sys.platform == "win32":
                query = subprocess.run(["schtasks.exe", "/Query", "/TN", f"SSDiskDB-{identifier}"], capture_output=True)
                assert query.returncode != 0, "the sign-in task remained registered"
            else:
                assert all(not plist.exists() for plist in plists), "launchd plist remained installed"
            cli("uninstall")  # idempotent when already removed
            print(f"{sys.platform} {'daemon' if daemon else 'per-user service'}: install, health, stop/start, persistence and uninstall passed")
        finally:
            cleanup = cli("uninstall", check=False)
            if cleanup.returncode:
                raise RuntimeError(f"service cleanup failed for dedicated test home {home}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--daemon", action="store_true")
    args = parser.parse_args()
    test(args.bundle.resolve(), args.daemon)
