"""The gRPC transport against a scripted server in this process."""

from __future__ import annotations

import json
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import grpc
import pytest

from ssdiskdb import (
    AuthenticationError,
    OperationError,
    SSDiskDB,
    SSDiskDBConnectionError,
    SSDiskDBError,
    SSDiskDBTimeoutError,
)
from ssdiskdb._grpc import _METHODS


class GrpcServer:
    """Answers Call with ``answer(request, context)``, and keeps the requests and the clients' addresses."""

    def __init__(self, answer=lambda request, context: "null", port=0):
        self.answer = answer
        self.requests = []
        self.peers = set()
        self.metadata = {}
        self.server = grpc.server(ThreadPoolExecutor(32))
        self.server.add_generic_rpc_handlers((self,))
        self.port = self.server.add_insecure_port(f"127.0.0.1:{port}")
        self.url = f"ssdiskdb://key@127.0.0.1:{self.port}/app"
        self.server.start()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.server.stop(None).wait()

    def service(self, details):
        name = details.method.rsplit("/", 1)[1]
        _, request_type, response_type = _METHODS[name]

        def handle(request, context):
            self.peers.add(context.peer())
            self.metadata = dict(context.invocation_metadata())
            if name == "Handshake":
                return response_type(accepted=True, server_id=request.server_id, server_version="1.2.3")
            self.requests.append((request.method, json.loads(request.args_json)))
            return response_type(result_json=self.answer(request, context))

        return grpc.unary_unary_rpc_method_handler(
            handle, request_deserializer=request_type.FromString, response_serializer=response_type.SerializeToString
        )


def refuse(code, details):
    return lambda request, context: context.abort(code, details)


def test_calls_carry_the_identity_and_wire_values():
    with GrpcServer(lambda *_: '{"$ssdb":"buffer","base64":"dg=="}') as server, SSDiskDB.connect(server.url) as db:
        assert db.server_version == "1.2.3"
        assert db.get("ключ") == b"v"
        db.set("k", b"v", ttl_ms=5)
        assert server.requests == [("get", ["ключ"]), ("set", ["k", {"$ssdb": "buffer", "base64": "dg=="}, {"ttl": 5}])]
        assert server.metadata["authorization"] == "Bearer key"
        assert server.metadata["x-ssdiskdb-server-id"] == "app"


def test_one_connection_serves_concurrent_threads():
    def slow(request, context):
        time.sleep(0.01)
        return "1"

    with GrpcServer(slow) as server, SSDiskDB(server.url) as db:
        with ThreadPoolExecutor(16) as pool:
            assert set(pool.map(lambda _: db.incr("k"), range(200))) == {1}
        assert len(server.requests) == 200
        assert len(server.peers) == 1


def test_reconnects_after_the_server_restarts():
    with GrpcServer(lambda *_: "1") as server, SSDiskDB(server.url) as db:
        db.incr("k")
        port = server.port
        server.server.stop(None).wait()
        with pytest.raises(SSDiskDBConnectionError):
            db.incr("k")
        with GrpcServer(lambda *_: "2", port=port):
            deadline = time.monotonic() + 15
            while True:
                try:
                    assert db.incr("k") == 2
                    break
                except SSDiskDBConnectionError:
                    assert time.monotonic() < deadline
                    time.sleep(0.05)


def test_an_interrupted_write_is_not_repeated_and_a_read_is_repeated_once():
    with GrpcServer(refuse(grpc.StatusCode.UNAVAILABLE, "connection reset")) as server, SSDiskDB(server.url) as db:
        with pytest.raises(SSDiskDBConnectionError) as write:
            db.incr("k")
        assert write.value.outcome_unknown
        assert len(server.requests) == 1
        with pytest.raises(SSDiskDBConnectionError) as read:
            db.get("k")
        assert not read.value.outcome_unknown
        assert len(server.requests) == 3


def test_timeouts():
    release = threading.Event()

    def hang(request, context):
        release.wait(10)
        return "null"

    with GrpcServer(hang) as server, SSDiskDB(server.url, timeout=0.2) as db:
        with pytest.raises(SSDiskDBTimeoutError) as write:
            db.set("k", 1)
        assert write.value.outcome_unknown
        with pytest.raises(SSDiskDBTimeoutError) as read:
            db.get("k")
        assert not read.value.outcome_unknown
        assert len(server.requests) == 2
        release.set()


def test_connect_timeout():
    with socket.create_server(("127.0.0.1", 0)) as silent:  # accepts, and never speaks HTTP/2
        url = f"ssdiskdb://key@127.0.0.1:{silent.getsockname()[1]}/app"
        with pytest.raises(SSDiskDBTimeoutError, match="timed out") as caught:
            SSDiskDB(url, connect_timeout=0.3).set("k", 1)
        assert not caught.value.outcome_unknown


@pytest.mark.parametrize(
    "code, expected, status",
    [
        (grpc.StatusCode.UNAUTHENTICATED, AuthenticationError, None),
        (grpc.StatusCode.PERMISSION_DENIED, AuthenticationError, None),
        (grpc.StatusCode.INVALID_ARGUMENT, OperationError, 400),
        (grpc.StatusCode.RESOURCE_EXHAUSTED, OperationError, 413),
        (grpc.StatusCode.INTERNAL, OperationError, 500),
        (grpc.StatusCode.FAILED_PRECONDITION, OperationError, 500),
    ],
)
def test_status_codes(code, expected, status):
    with GrpcServer(refuse(code, "no such luck, key")) as server, SSDiskDB(server.url) as db:
        with pytest.raises(expected, match="^no such luck, <redacted>$") as caught:
            db.get("k")
        assert getattr(caught.value, "status", None) == status
        assert len(server.requests) == 1


def test_close():
    with GrpcServer() as server:
        db = SSDiskDB(server.url)
        db.get("k")
        db.close()
        db.close()
        with pytest.raises(SSDiskDBError, match="closed"):
            db.get("k")


def test_program_ends_without_close():
    code = "import sys, ssdiskdb; db = ssdiskdb.connect(sys.argv[1]); db.set('k', 1)"
    with GrpcServer() as server:
        subprocess.run([sys.executable, "-c", code, server.url], check=True, timeout=20)


@pytest.mark.parametrize("status, unknown", [("404 Not Found", False), ("502 Bad Gateway", True)])
def test_http_status_instead_of_grpc(status, unknown):
    """An HTTP port answers 404: nothing was written. A proxy that lost the server leaves that open."""
    error = SSDiskDB("ssdiskdb://key@127.0.0.1:1/app")._transport._translate(HttpStatus(status), read_only=False)
    assert isinstance(error, SSDiskDBConnectionError)
    assert error.outcome_unknown is unknown


class HttpStatus(grpc.RpcError):
    def __init__(self, status):
        self.status = status

    def code(self):
        return grpc.StatusCode.UNAVAILABLE

    def details(self):
        return f"Received http2 header with status: {self.status[:3]}"
