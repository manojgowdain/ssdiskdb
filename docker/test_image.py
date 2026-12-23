"""Tests a built SSDiskDB 1.0 image with throw-away containers and a throw-away volume.

  python docker/test_image.py ssdiskdb:1.0.0-dev
"""
import http.cookiejar
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request

image = sys.argv[1]
name = "ssdb-image-test-" + secrets.token_hex(4)
jar = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))


def docker(*args, check=True):
    done = subprocess.run(["docker", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and done.returncode:
        raise SystemExit(f"docker {' '.join(args)}: {done.stdout}{done.stderr}")
    return done.stdout + done.stderr


def ok(what, passed, detail=""):
    print("PASS" if passed else "FAIL", what, "" if passed else detail, flush=True)
    if not passed:
        raise SystemExit(1)


def port(inner):
    return docker("port", name, str(inner)).split(":")[-1].strip()


def call(inner, path, body=None, headers=None, method=None):
    request = urllib.request.Request(
        f"http://127.0.0.1:{port(inner)}{path}", None if body is None else json.dumps(body).encode(),
        {"Content-Type": "application/json", **(headers or {})}, method=method)
    try:
        with jar.open(request, timeout=10) as reply:
            return reply.status, reply.read().decode()
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


def start():
    docker("run", "-d", "--name", name, "-v", f"{name}:/data",
           *(x for p in (8970, 8971, 8972) for x in ("-p", f"127.0.0.1::{p}")), image)
    healthy()


def healthy():
    for _ in range(60):
        state = docker("inspect", "-f", "{{.State.Status}} {{.State.Health.Status}}", name).strip()
        if state == "running healthy":
            return
        if state.startswith("exited"):
            break
        time.sleep(1)
    ok("container becomes healthy", False, state + "\n" + docker("logs", name))


try:
    start()
    ok("engine and dashboard are healthy", True)
    status, page = call(8970, "/")
    ok("the dashboard page loads", status == 200 and "<div id=\"root\"" in page, page[:200])
    token = re.search(r"setup token: (\S+)", docker("logs", name))
    ok("the first start prints a setup token", bool(token), docker("logs", name))
    admin = {"username": "image-admin", "password": secrets.token_urlsafe(18)}
    status, text = call(8970, "/api/setup", {"token": token.group(1), **admin})
    ok("an admin account can be created", status == 200, text)
    status, text = call(8970, "/api/servers", {"address": "image-app"})
    ok("an app server gets an API key", status in (200, 201), text)
    key = {"X-Server-Id": "image-app", "X-API-Key": json.loads(text)["apiKey"]}
    status, text = call(8971, "/v1/set", ["image:key", "kept"], key)
    ok("a value is stored over HTTP", status == 200, text)
    status, text = call(8971, "/v1/get", ["image:key"], {**key, "X-API-Key": "wrong"})
    ok("a wrong API key is refused", status == 403, text)
    # Real applications: the Node and Go SDKs from this repository, over gRPC and HTTP.
    sdk = Path(__file__).with_name("sdk-check")
    env = {**os.environ, "SSDB_HTTP": f"127.0.0.1:{port(8971)}", "SSDB_GRPC": f"127.0.0.1:{port(8972)}",
           "SSDB_ID": key["X-Server-Id"], "SSDB_KEY": key["X-API-Key"]}
    for sdk_name, command in (("Node", ["node", "check.mjs"]), ("Go", ["go", "run", "."])):
        done = subprocess.run(command, cwd=sdk, env=env, capture_output=True, text=True)
        ok(f"the {sdk_name} SDK works over gRPC and HTTP", done.returncode == 0, done.stdout + done.stderr)
    cli = lambda *args: docker("exec", "-u", "ssdiskdb", name, "ssdiskdb", *args, "--path", "/data/ssdb-local-db")
    cli("db", "call", "set", '["cli:key",{"from":"cli"}]')
    ok("the CLI writes and reads data", '"cli"' in cli("db", "call", "get", '["cli:key"]'))
    ok("the CLI lists the app server", "image-app" in cli("server", "list"))
    who = docker("exec", name, "bash", "-c", "for p in /proc/[0-9]*; do printf '%s %s\\n' \"$(cat $p/comm)\" \"$(awk '/^Uid/{print $2}' $p/status)\"; done")
    ok("engine and dashboard do not run as root", "ssdiskdb-server 10001" in who and re.search(r"ssdiskdb-dashbo\w* 10001", who), who)

    def kept():
        status, text = call(8971, "/v1/get", ["image:key"], key)
        return status == 200 and "kept" in text, f"{status} {text}"

    docker("restart", name)
    healthy()
    ok("data survives a restart", *kept())
    started = time.monotonic()
    docker("stop", "-t", "30", name)
    code = docker("inspect", "-f", "{{.State.ExitCode}}", name).strip()
    ok("the container stops cleanly", code in ("0", "143") and time.monotonic() - started < 25, code)
    docker("rm", name)
    start()
    ok("data survives a new container", *kept())
    status, text = call(8970, "/api/login", admin)
    ok("the admin account survives a new container", status == 200, text)
    docker("exec", name, "bash", "-c", "pkill ssdiskdb-server 2>/dev/null || for p in /proc/[0-9]*; do [ \"$(cat $p/comm)\" = ssdiskdb-server ] && kill ${p#/proc/}; done; true", check=False)
    time.sleep(3)
    ok("the container stops when the engine stops", docker("inspect", "-f", "{{.State.Status}}", name).strip() == "exited")
    print("all passed")
finally:
    docker("rm", "-f", name, check=False)
    docker("volume", "rm", "-f", name, check=False)
