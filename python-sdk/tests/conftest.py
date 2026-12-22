"""Fixtures for the integration tests, which run once per transport (gRPC and HTTP).

They start a server in a temporary folder: ``ssdiskdb-server`` if SSDISKDB_SERVER
is its path, or the 0.x Node.js server if SSDISKDB_CLI is the path of its
``cli/index.js`` (with ``node`` on the PATH). To use a running server instead, set
SSDISKDB_TEST_URL (HTTP) and/or SSDISKDB_TEST_GRPC_URL; that namespace is flushed!
Without any of them the tests are skipped.
"""

from __future__ import annotations

import os
import shutil
import socket
import sqlite3
import subprocess
import time
from pathlib import Path

import pytest

from ssdiskdb import AsyncSSDiskDB, SSDiskDB, SSDiskDBError

API_KEY = "python-sdk-test-key"
SERVER_IDS = ("python-test", "python-other")
SAMPLE_CONFIG = Path(__file__).parents[2] / "conformance" / "corpus" / "sqlite" / "v0.5-config.sqlite"


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def rust_server(executable, folder, http, grpc):
    """Registers the server IDs in a copy of the sample configuration, and returns the start command."""
    config = folder / "ssdiskdb-config.sqlite"
    shutil.copyfile(SAMPLE_CONFIG, config)
    database = sqlite3.connect(config)
    with database:
        for server_id in SERVER_IDS:
            database.execute("INSERT INTO servers VALUES (?, ?, 'allowed', 0)", (server_id, API_KEY))
    database.close()
    return [executable, "--path", str(folder), "--host", "127.0.0.1", "--port", http, "--grpc-port", grpc, "--admin-port", "0"]


def node_server(node, cli, folder, http, grpc):
    for server_id in SERVER_IDS:
        subprocess.run(
            [node, cli, "server", "add", server_id, API_KEY, "--path", str(folder)], check=True, capture_output=True, timeout=60
        )
    return [node, cli, "start", "--path", str(folder), "--port", http, "--grpc-port", grpc]


@pytest.fixture(scope="session")
def server_urls(tmp_path_factory):
    """The connection URL of each transport."""
    given = {"http": os.environ.get("SSDISKDB_TEST_URL"), "grpc": os.environ.get("SSDISKDB_TEST_GRPC_URL")}
    if any(given.values()):
        if given["http"]:
            given["http"] = given["http"].replace("ssdiskdb://", "ssdiskdb+http://")
        yield given
        return
    executable, cli, node = os.environ.get("SSDISKDB_SERVER"), os.environ.get("SSDISKDB_CLI"), shutil.which("node")
    folder = tmp_path_factory.mktemp("server")
    data = folder / "db"
    data.mkdir()
    http, grpc = str(free_port()), str(free_port())
    if executable:
        command = rust_server(executable, data, http, grpc)
    elif cli and node:
        command = node_server(node, cli, data, http, grpc)
    else:
        pytest.skip("set SSDISKDB_SERVER, SSDISKDB_CLI (with node on the PATH), SSDISKDB_TEST_URL or SSDISKDB_TEST_GRPC_URL")

    urls = {
        "http": f"ssdiskdb+http://{API_KEY}@127.0.0.1:{http}/python-test",
        "grpc": f"ssdiskdb://{API_KEY}@127.0.0.1:{grpc}/python-test",
    }
    with open(folder / "server.log", "w+", encoding="utf-8") as log:
        process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 60
            for url in urls.values():
                while True:
                    try:
                        SSDiskDB.connect(url).close()
                        break
                    except SSDiskDBError:
                        if process.poll() is not None or time.monotonic() > deadline:
                            log.seek(0)
                            pytest.fail("the server did not start:\n" + log.read())
                        time.sleep(0.1)
            yield urls
        finally:
            process.terminate()
            process.wait(timeout=30)


@pytest.fixture(scope="session", params=["grpc", "http"])
def server_url(request, server_urls):
    if not server_urls[request.param]:
        pytest.skip(f"no URL for {request.param}")
    return server_urls[request.param]


@pytest.fixture
def db(server_url):
    with SSDiskDB.from_url(server_url) as client:
        client.flush()
        yield client


@pytest.fixture
def run_async(server_url):
    """Runs ``test(client)``, a coroutine function, against an empty namespace."""
    import asyncio

    async def main(test):
        async with await AsyncSSDiskDB.connect(server_url) as client:
            await client.flush()
            return await test(client)

    return lambda test: asyncio.run(main(test))
