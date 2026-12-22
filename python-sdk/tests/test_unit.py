"""Tests that need no SSDiskDB server."""

from __future__ import annotations

import inspect
import json
import re
import socket
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

import ssdiskdb
from ssdiskdb import (
    MISSING,
    RateLimitResult,
    AsyncSSDiskDB,
    AuthenticationError,
    ConfigurationError,
    OperationError,
    SSDiskDB,
    SSDiskDBConnectionError,
    SSDiskDBError,
    SSDiskDBTimeoutError,
)
from ssdiskdb._url import parse_url
from ssdiskdb._wire import decode, encode


@pytest.mark.parametrize(
    "value",
    [
        None, True, 0, -5, 1.5, 2**53 - 1, "", "héllo 🚀", b"", b"\x00\xff", [1, [b"x"]], {"a": {"b": b"c"}},
        {"$ssdb": "undefined"}, {"$ssdb": "buffer", "base64": "AAAA"}, {"$ssdb": {"$ssdb": 1}, "x": [{"$ssdb": None}]},
        {"__proto__": {"polluted": True}},
    ],
)  # fmt: skip
def test_wire_round_trip(value):
    assert decode(json.loads(json.dumps(encode(value)))) == value


def test_wire_format():
    assert encode(b"hi") == {"$ssdb": "buffer", "base64": "aGk="}
    assert encode(MISSING) == {"$ssdb": "undefined"}
    assert encode({"$ssdb": 1, "b": b""}) == {"$ssdb": "object", "value": {"$ssdb": 1, "b": {"$ssdb": "buffer", "base64": ""}}}
    assert encode({"a": MISSING, "b": 1}) == {"b": 1}
    assert encode((1, 2)) == [1, 2]
    assert decode([{"$ssdb": "undefined"}]) == [None]
    # Unknown tags are plain data, as in the Node.js client.
    assert decode({"$ssdb": "later", "x": 1}) == {"$ssdb": "later", "x": 1}


@pytest.mark.parametrize("value", [2**53, -(2**53), float("nan"), float("inf")])
def test_wire_refuses_numbers_that_would_change(value):
    with pytest.raises(ValueError):
        encode([value])


@pytest.mark.parametrize("value", [object(), {1, 2}, {1: "a"}, datetime.now()])
def test_wire_refuses_other_types(value):
    with pytest.raises(TypeError):
        encode(value)


def test_url_forms():
    assert parse_url("ssdiskdb://key@db.example:8971/app") == (False, "db.example", 8971, "", "key", "app")
    assert parse_url("ssdiskdb+https://key@db.example/app") == (True, "db.example", 8971, "", "key", "app")
    assert parse_url("ssdiskdb://key@[::1]/app").port == 8971
    assert parse_url("ssdiskdb://key@[::1]:8971/fe80::1%eth0") == (False, "::1", 8971, "", "key", "fe80::1%eth0")
    assert parse_url("https://proxy.example/db/", "key", "app") == (True, "proxy.example", 443, "/db", "key", "app")


@pytest.mark.parametrize(
    "url, message",
    [
        ("ssdiskdb+grpc://key@host:8972/app", "speaks HTTP"),
        ("ssdiskdb+encry://key@host:8971/app", "encryption was removed"),
        ("ssdiskdb://key@host:8971/app?key=abc", "encryption was removed"),
        ("ssdiskdb://key@host:8971", "invalid connection URL"),
        ("ssdiskdb://host:8971/app", "invalid connection URL"),
        ("redis://localhost:6379", "invalid connection URL"),
        ("ssdiskdb://key@host:port/app", "invalid host"),
        ("ssdiskdb://key\r\nX: y@host:1/app", "HTTP header"),
        ("http://host:8971", "api_key is required"),
    ],
)
def test_bad_urls(url, message):
    with pytest.raises(ConfigurationError, match=message):
        SSDiskDB(url)


def test_the_url_error_does_not_show_the_api_key():
    with pytest.raises(ConfigurationError) as caught:
        SSDiskDB("ssdiskdb://secret-key@host:8971")
    assert "secret-key" not in str(caught.value)


class StubServer:
    """Answers each request with the next scripted raw response.

    ``None`` closes the connection instead of answering; ``"hang"`` never answers.
    Every request's JSON body is kept in ``requests``.
    """

    def __init__(self, *script):
        self.script = list(script)
        self.requests = []
        self.connections = 0
        self.stop = threading.Event()
        self.listener = socket.create_server(("127.0.0.1", 0))
        self.url = f"ssdiskdb://key@127.0.0.1:{self.listener.getsockname()[1]}/app"
        threading.Thread(target=self._accept, daemon=True).start()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.listener.close()

    def _accept(self):
        while True:
            try:
                connection, _ = self.listener.accept()
            except OSError:
                return
            self.connections += 1
            threading.Thread(target=self._serve, args=(connection,), daemon=True).start()

    def _serve(self, connection):
        with connection, connection.makefile("rb") as stream:
            while stream.readline():
                length = 0
                while (line := stream.readline().strip()) != b"":
                    if line.lower().startswith(b"content-length:"):
                        length = int(line.split(b":")[1])
                self.requests.append(json.loads(stream.read(length) or b"null"))
                answer = self.script.pop(0)
                if answer is None:
                    return
                if answer == "hang":
                    self.stop.wait(10)
                    return
                connection.sendall(answer)


def response(body, status=200):
    data = body if isinstance(body, bytes) else json.dumps({"result": body}).encode()
    return b"HTTP/1.1 %d X\r\nContent-Length: %d\r\n\r\n%s" % (status, len(data), data)


def test_request_body_is_ascii_and_connection_is_reused():
    with StubServer(response("é"), response(1)) as server, SSDiskDB(server.url) as db:
        assert db.get("ключ") == "é"
        assert db.set("k", b"v", ttl_ms=timedelta(seconds=1.5)) is True
        assert server.connections == 1
    assert server.requests == [
        {"action": "get", "args": ["ключ"], "wire": 2},
        {"action": "set", "args": ["k", {"$ssdb": "buffer", "base64": "dg=="}, {"ttl": 1500}], "wire": 2},
    ]


def test_a_read_is_repeated_once_when_a_reused_connection_fails():
    with StubServer(response(1), None, response("value")) as server, SSDiskDB(server.url) as db:
        db.set("k", "value")
        assert db.get("k") == "value"
        assert server.connections == 2


def test_a_write_is_never_repeated():
    with StubServer(response(1), None, response(2)) as server, SSDiskDB(server.url) as db:
        db.incr("k")
        with pytest.raises(SSDiskDBConnectionError) as caught:
            db.incr("k")
        assert caught.value.outcome_unknown
        assert len(server.requests) == 2
        assert db.incr("k") == 2  # the next call opens a new connection


def test_timeout():
    with StubServer("hang", "hang") as server, SSDiskDB(server.url, timeout=0.1) as db:
        with pytest.raises(SSDiskDBTimeoutError) as caught:
            db.set("k", 1)
        assert caught.value.outcome_unknown
        with pytest.raises(SSDiskDBTimeoutError) as caught:
            db.get("k")
        assert not caught.value.outcome_unknown
        assert len(server.requests) == 2


def test_connection_refused():
    with socket.socket() as unused:
        unused.bind(("127.0.0.1", 0))
        port = unused.getsockname()[1]
        with pytest.raises(SSDiskDBConnectionError, match="cannot connect") as caught:
            SSDiskDB(f"ssdiskdb://key@127.0.0.1:{port}/app").set("k", 1)
    assert not caught.value.outcome_unknown


def test_error_answers():
    script = [
        response(b"Forbidden: Client server not allowed", 403),
        response(b"RPC Error: ERR no such key", 400),
        response(b"bad gateway", 502),
        response(b"<html>not a database</html>"),
    ]
    with StubServer(*script) as server, SSDiskDB(server.url) as db:
        with pytest.raises(AuthenticationError, match="Forbidden"):
            db.get("k")
        with pytest.raises(OperationError, match="^ERR no such key$") as caught:
            db.rename("a", "b")
        assert caught.value.status == 400
        with pytest.raises(SSDiskDBConnectionError) as unavailable:
            db.set("k", 1)
        assert unavailable.value.outcome_unknown
        with pytest.raises(SSDiskDBError, match="not from an SSDiskDB server"):
            db.get("k")


def test_a_closed_client_refuses_calls():
    db = SSDiskDB("ssdiskdb://key@127.0.0.1:1/app")
    db.close()
    with pytest.raises(SSDiskDBError, match="closed"):
        db.get("k")


def test_argument_mistakes_are_caught_before_sending():
    db = SSDiskDB("ssdiskdb://key@127.0.0.1:1/app")
    with pytest.raises(TypeError):
        db.mget("key")
    with pytest.raises(ValueError, match="ttl"):
        db.batch([{"type": "set", "key": "a", "value": 1, "ttl": 5}])
    with pytest.raises(ValueError, match="timezone"):
        db.expireat("a", datetime(2030, 1, 1))


def test_expireat_datetime():
    with StubServer(response(True)) as server, SSDiskDB(server.url) as db:
        db.expireat("a", datetime(2030, 1, 1, 0, 0, 0, 123999, tzinfo=timezone.utc))
        assert server.requests[0]["args"] == ["a", 1893456000123]


def test_async_client_has_every_method():
    def methods(cls):
        return {name for name, value in vars(cls).items() if not name.startswith("_") and (inspect.isfunction(value) or isinstance(value, classmethod))}

    assert methods(AsyncSSDiskDB) == methods(SSDiskDB)


def test_operations_match_the_servers_catalog():
    """In a checkout of the repository: every operation is covered, and called as the right kind (read or write)."""
    catalog = Path(__file__).parents[2] / "legacy" / "node-0.x" / "core" / "operation-catalog.ts"
    if not catalog.exists():
        pytest.skip("not in a repository checkout")
    text = catalog.read_text(encoding="utf-8").split("ADMIN_OPERATIONS")[0]
    expected = {name: read_only == "true" for name, read_only in re.findall(r'name: "(\w+)".*?readOnly: (true|false)', text)}
    source = (Path(ssdiskdb.__file__).parent / "client.py").read_text(encoding="utf-8")
    actual = {name: kind == "read" for kind, name in re.findall(r'self\._(read|write)\(\s*"(\w+)"', source)}
    assert actual == expected


def test_rate_limit_sends_options():
    answer = {"allowed": True, "limit": 3, "remaining": 2, "retryAfter": 0, "resetAfter": 1000}
    with StubServer(response(answer), response(answer), response(answer)) as server, SSDiskDB(server.url) as db:
        result = db.rate_limit("api:1", limit=3, period_ms=3000)
        assert result == RateLimitResult(allowed=True, limit=3, remaining=2, retry_after=0, reset_after=1000)
        db.rate_limit("api:1", limit=3, period_ms=timedelta(seconds=3), burst=5, cost=0)
        db.rate_limit("api:1", limit=3, period_ms=3000, cost=2)
    assert [request["args"] for request in server.requests] == [
        ["api:1", {"limit": 3, "period": 3000}],
        ["api:1", {"limit": 3, "period": 3000, "burst": 5, "cost": 0}],
        ["api:1", {"limit": 3, "period": 3000, "cost": 2}],
    ]
    assert [request["action"] for request in server.requests] == ["rateLimit"] * 3
