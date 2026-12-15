"""Fixtures for the integration tests.

They use the server at SSDISKDB_TEST_URL if it is set (its namespace is flushed!).
Otherwise they start a server in a temporary folder, which needs ``node`` on the
PATH and SSDISKDB_CLI set to the path of SSDiskDB's ``cli/index.js``. Without
either they are skipped.
"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import time

import pytest

from ssdiskdb import AsyncSSDiskDB, SSDiskDB, SSDiskDBError

API_KEY = "python-sdk-test-key"


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.fixture(scope="session")
def server_url(tmp_path_factory):
    if os.environ.get("SSDISKDB_TEST_URL"):
        yield os.environ["SSDISKDB_TEST_URL"]
        return
    cli = os.environ.get("SSDISKDB_CLI")
    node = shutil.which("node")
    if not cli or not node:
        pytest.skip("set SSDISKDB_TEST_URL, or SSDISKDB_CLI with node on the PATH")

    folder = tmp_path_factory.mktemp("server")
    database = str(folder / "db")
    for server_id in ("python-test", "python-other"):
        subprocess.run([node, cli, "server", "add", server_id, API_KEY, "--path", database], check=True, capture_output=True, timeout=60)
    port = free_port()
    command = [node, cli, "start", "--path", database, "--port", str(port), "--grpc-port", str(free_port())]
    url = f"ssdiskdb://{API_KEY}@127.0.0.1:{port}/python-test"
    with open(folder / "server.log", "w+", encoding="utf-8") as log:
        process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 60
            while True:
                try:
                    SSDiskDB.connect(url).close()
                    break
                except SSDiskDBError:
                    if process.poll() is not None or time.monotonic() > deadline:
                        log.seek(0)
                        pytest.fail("the server did not start:\n" + log.read())
                    time.sleep(0.1)
            yield url
        finally:
            process.terminate()
            process.wait(timeout=30)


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
