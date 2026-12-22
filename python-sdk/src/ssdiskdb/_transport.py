"""HTTP transport: a small thread-safe pool of keep-alive connections."""

from __future__ import annotations

import base64
import http.client
import json
import os
import selectors
import socket
import ssl
import threading
import time
from typing import Any, Optional

from ._url import Target
from ._wire import decode, encode
from .errors import (
    AuthenticationError,
    OperationError,
    SSDiskDBConnectionError,
    SSDiskDBError,
    SSDiskDBTimeoutError,
)

# The server (Node.js) closes a connection after 5 idle seconds. Dropping it
# earlier on this side avoids writing to a connection that is being closed.
_MAX_IDLE_SECONDS = 4.0
# Statuses that a proxy answers with when it lost the server.
_GATEWAY_STATUSES = (502, 503, 504)


class HttpTransport:
    def __init__(
        self,
        target: Target,
        *,
        timeout: Optional[float],
        connect_timeout: Optional[float],
        max_idle_connections: int,
        ssl_context: Optional[ssl.SSLContext],
    ) -> None:
        self._target = target
        self._timeout = timeout
        self._connect_timeout = connect_timeout
        self._max_idle = max_idle_connections
        self._ssl_context = (ssl_context or ssl.create_default_context()) if target.secure else None
        self._headers = {
            "X-API-Key": target.api_key,
            "X-Server-Id": target.server_id,
            "Content-Type": "application/json",
        }
        self.server_id = target.server_id
        self.server_version: Optional[str] = None
        self._lock = threading.Lock()
        self._idle: list[tuple[http.client.HTTPConnection, float]] = []
        self._pid = os.getpid()
        self._closed = False

    def call(self, action: str, args: tuple[Any, ...], *, read_only: bool) -> Any:
        """Run one operation through ``/api/rpc``."""
        payload = json.dumps(
            {"action": action, "args": encode(args), "wire": 2},
            separators=(",", ":"),
            allow_nan=False,
            # Keep the body ASCII: the server decodes it chunk by chunk, which
            # can damage a multi-byte character that spans two chunks.
            ensure_ascii=True,
        ).encode("ascii")
        answer = self.request("POST", "/api/rpc", payload, read_only=read_only)
        return decode(answer.get("result"))

    def publish(self, subject: str, payload: bytes) -> int:
        body = json.dumps({"subject": subject, **_message(payload)}).encode("ascii")
        return int(self.request("POST", "/v1/publish", body, read_only=False)["receivers"])

    def request_reply(self, subject: str, payload: bytes, timeout_ms: int) -> bytes:
        body = json.dumps({"subject": subject, "timeoutMs": timeout_ms, **_message(payload)}).encode("ascii")
        answer = self.request("POST", "/v1/request", body, read_only=False)
        message = answer.get("message", "")
        return base64.b64decode(message) if answer.get("encoding") == "base64" else message.encode("utf-8")

    def handshake(self) -> None:
        version = self.request("GET", "/api/handshake", read_only=True).get("server_version")
        self.server_version = version if isinstance(version, str) else None

    def heartbeat(self) -> None:
        body = json.dumps({"serverId": self.server_id}).encode("ascii")
        self.request("POST", "/api/heartbeat", body, read_only=True)

    def request(self, method: str, path: str, body: Optional[bytes] = None, *, read_only: bool) -> dict[str, Any]:
        connection = self._take_idle()
        if connection is not None:
            try:
                return self._exchange(connection, method, path, body, read_only)
            except SSDiskDBTimeoutError:
                raise
            except SSDiskDBConnectionError:
                # The server may have closed the reused connection. Only a read
                # may be repeated: a write could have been applied already.
                if not read_only:
                    raise
        return self._exchange(self._connect(), method, path, body, read_only)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            idle, self._idle = self._idle, []
        for connection, _ in idle:
            connection.close()

    def _connect(self) -> http.client.HTTPConnection:
        target = self._target
        connection: http.client.HTTPConnection
        if target.secure:
            connection = http.client.HTTPSConnection(
                target.host, target.port, timeout=self._connect_timeout, context=self._ssl_context
            )
        else:
            connection = http.client.HTTPConnection(target.host, target.port, timeout=self._connect_timeout)
        address = f"{target.host}:{target.port}"
        try:
            connection.connect()
        except socket.timeout as error:
            connection.close()
            raise SSDiskDBTimeoutError(f"connecting to {address} timed out") from error
        except OSError as error:
            connection.close()
            raise SSDiskDBConnectionError(f"cannot connect to {address}: {error}") from error
        connection.sock.settimeout(self._timeout)
        return connection

    def _exchange(
        self, connection: http.client.HTTPConnection, method: str, path: str, body: Optional[bytes], read_only: bool
    ) -> dict[str, Any]:
        try:
            connection.request(method, self._target.path + path, body, self._headers)
            response = connection.getresponse()
            data = response.read()
        except socket.timeout as error:
            connection.close()
            raise SSDiskDBTimeoutError("the server did not answer in time", outcome_unknown=not read_only) from error
        except (OSError, http.client.HTTPException) as error:
            connection.close()
            raise SSDiskDBConnectionError(
                f"the connection failed during the request: {error or type(error).__name__}", outcome_unknown=not read_only
            ) from error
        except BaseException:
            # For example KeyboardInterrupt: a half-read connection must not be reused.
            connection.close()
            raise
        self._give_back(connection)
        return _parse(response.status, data, read_only)

    def _take_idle(self) -> Optional[http.client.HTTPConnection]:
        stale = []
        found = None
        with self._lock:
            if self._closed:
                raise SSDiskDBError("the client is closed")
            if self._pid != os.getpid():
                # After a fork the sockets are shared with the parent process.
                self._idle = []
                self._pid = os.getpid()
            while self._idle and found is None:
                connection, since = self._idle.pop()
                if time.monotonic() - since < _MAX_IDLE_SECONDS and not _readable(connection.sock):
                    found = connection
                else:
                    stale.append(connection)
        for connection in stale:
            connection.close()
        return found

    def _give_back(self, connection: http.client.HTTPConnection) -> None:
        # http.client drops the socket itself when the server asked to close.
        if connection.sock is None:
            return
        with self._lock:
            if not self._closed and len(self._idle) < self._max_idle:
                self._idle.append((connection, time.monotonic()))
                return
        connection.close()


def _readable(sock: Any) -> bool:
    """True if an idle socket has something to read, which means the server closed it."""
    with selectors.DefaultSelector() as selector:
        selector.register(sock, selectors.EVENT_READ)
        return bool(selector.select(timeout=0))


def _parse(status: int, data: bytes, read_only: bool) -> dict[str, Any]:
    if status == 200:
        try:
            answer = json.loads(data)
        except ValueError:
            answer = None
        if not isinstance(answer, dict):
            raise SSDiskDBError("the answer is not from an SSDiskDB server; check the host and the HTTP port")
        return answer
    message = data.decode("utf-8", "replace").strip()
    if status == 403:
        raise AuthenticationError(message or "the server refused the API key or server ID")
    if status in _GATEWAY_STATUSES:
        raise SSDiskDBConnectionError(f"a proxy answered with HTTP status {status}", outcome_unknown=not read_only)
    if message.startswith("RPC Error: "):
        message = message[len("RPC Error: ") :]
    raise OperationError(message or f"HTTP status {status}", status=status)


def _message(payload: bytes) -> dict[str, str]:
    """A pub/sub message body: text when it is UTF-8, otherwise base64."""
    try:
        return {"message": payload.decode("utf-8"), "encoding": "utf8"}
    except UnicodeDecodeError:
        return {"message": base64.b64encode(payload).decode("ascii"), "encoding": "base64"}
