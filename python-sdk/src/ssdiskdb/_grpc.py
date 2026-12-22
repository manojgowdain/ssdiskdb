"""gRPC transport: one channel (an HTTP/2 connection) shared by every call and thread."""

from __future__ import annotations

import base64
import json
import os
import socket
import threading
import weakref
from typing import Any, Callable, Optional

import grpc
from google.protobuf import descriptor_pb2, descriptor_pool, message_factory

from ._data_proto import DESCRIPTOR_SET
from ._url import Target
from ._wire import decode, encode
from .errors import (
    AuthenticationError,
    OperationError,
    SSDiskDBConnectionError,
    SSDiskDBError,
    SSDiskDBTimeoutError,
)

_SERVICE = "ssdiskdb.v1.SSDiskDB"
# What the server accepts, and more than gRPC's default of 4 MiB for answers.
_MAX_MESSAGE_BYTES = 16 * 1024 * 1024
_CHANNEL_OPTIONS = [
    ("grpc.max_receive_message_length", _MAX_MESSAGE_BYTES),
    ("grpc.max_send_message_length", _MAX_MESSAGE_BYTES),
    ("grpc.keepalive_time_ms", 60_000),
    ("grpc.keepalive_timeout_ms", 20_000),
    # gRPC must never repeat a call by itself: a write could be applied twice.
    ("grpc.enable_retries", 0),
    # Clients do not share connections, so closing one cannot affect another.
    ("grpc.use_local_subchannel_pool", 1),
    # Find a restarted server again within seconds (the default backs off to 2 minutes).
    ("grpc.initial_reconnect_backoff_ms", 100),
    ("grpc.max_reconnect_backoff_ms", 2_000),
]
# How gRPC describes a call that failed before a connection existed.
_NOT_SENT = ("failed to connect to all addresses", "DNS resolution failed", "Name resolution failure")


def _methods() -> dict[str, tuple[str, Any, Any]]:
    """For each RPC of the contract: its path, request class and response class."""
    files = descriptor_pb2.FileDescriptorSet.FromString(base64.b64decode(DESCRIPTOR_SET))
    # A pool of our own: another package may register the same contract.
    pool = descriptor_pool.DescriptorPool()
    for file in files.file:
        pool.Add(file)
    service = pool.FindServiceByName(_SERVICE)
    message = message_factory.GetMessageClass
    return {
        method.name: (f"/{_SERVICE}/{method.name}", message(method.input_type), message(method.output_type))
        for method in service.methods
    }


_METHODS = _methods()


def _close_in(pid: int, channel: grpc.Channel) -> None:
    if pid == os.getpid():  # not in a forked child, which must leave the parent's connection alone
        channel.close()


class GrpcTransport:
    def __init__(
        self,
        target: Target,
        *,
        timeout: Optional[float],
        connect_timeout: Optional[float],
        root_certificates: Optional[bytes] = None,
        private_key: Optional[bytes] = None,
        certificate_chain: Optional[bytes] = None,
    ) -> None:
        host = f"[{target.host}]" if ":" in target.host else target.host
        self._address = f"{host}:{target.port}"
        self._credentials = (
            grpc.ssl_channel_credentials(root_certificates, private_key, certificate_chain) if target.secure else None
        )
        self._timeout = timeout
        self._connect_timeout = connect_timeout
        self._metadata = (("authorization", f"Bearer {target.api_key}"), ("x-ssdiskdb-server-id", target.server_id))
        self._api_key = target.api_key
        self.server_id = target.server_id
        self.server_version: Optional[str] = None
        self._lock = threading.Lock()
        self._channel: Optional[grpc.Channel] = None
        self._calls: dict[str, Callable[..., Any]] = {}
        self._pid = os.getpid()
        self._closed = False

    def call(self, action: str, args: tuple[Any, ...], *, read_only: bool) -> Any:
        """Run one operation of the catalog through the Call RPC."""
        encoded = json.dumps(encode(args), separators=(",", ":"), allow_nan=False)
        answer = self._run("Call", {"method": action, "args_json": encoded}, read_only=read_only)
        return decode(json.loads(answer.result_json)) if answer.result_json else None

    def publish(self, subject: str, payload: bytes) -> int:
        return int(self._run("Publish", {"subject": subject, "payload": payload}, read_only=False).receivers)

    def request_reply(self, subject: str, payload: bytes, timeout_ms: int) -> bytes:
        answer = self._run("Request", {"subject": subject, "payload": payload, "timeout_ms": timeout_ms}, read_only=False)
        return bytes(answer.payload)

    def handshake(self) -> None:
        answer = self._run("Handshake", {"server_id": self.server_id}, read_only=True)
        if not answer.accepted:
            raise AuthenticationError("the server rejected the handshake")
        self.server_version = answer.server_version or None

    def heartbeat(self) -> None:
        # The contract has no heartbeat RPC; a handshake is an authenticated call too.
        self.handshake()

    def close(self) -> None:
        with self._lock:
            self._closed = True
            channel, self._channel = self._channel, None
        if channel is not None:
            channel.close()

    def _run(self, method: str, fields: dict[str, Any], *, read_only: bool) -> Any:
        request = _METHODS[method][1](**fields)
        try:
            return self._stub(method)(request, timeout=self._timeout, metadata=self._metadata)
        except grpc.RpcError as error:
            failure = self._translate(error, read_only)
            # Only a read may be repeated, and not after a timeout: a write could have been applied already.
            again = read_only and isinstance(failure, SSDiskDBConnectionError) and not isinstance(failure, SSDiskDBTimeoutError)
            if not again:
                raise failure from error
        except ValueError as error:
            # grpcio raises this for a channel that another thread has closed.
            if self._closed:
                raise SSDiskDBError("the client is closed") from error
            raise
        try:
            return self._stub(method)(request, timeout=self._timeout, metadata=self._metadata)
        except grpc.RpcError as error:
            raise self._translate(error, read_only) from error

    def _stub(self, method: str) -> Callable[..., Any]:
        """The callable of an RPC on the shared channel, which is opened by the first call."""
        with self._lock:
            if self._closed:
                raise SSDiskDBError("the client is closed")
            if self._pid != os.getpid():
                # After a fork the connection belongs to the parent process.
                self._channel = None
                self._pid = os.getpid()
            if self._channel is None:
                self._channel = self._open()
                # Without this a program that never calls close() would hang at exit:
                # grpcio's connectivity thread runs until its channel is closed.
                weakref.finalize(self, _close_in, self._pid, self._channel)
                self._calls = {
                    name: self._channel.unary_unary(
                        path, request_serializer=request.SerializeToString, response_deserializer=response.FromString
                    )
                    for name, (path, request, response) in _METHODS.items()
                    if name in ("Handshake", "Call", "Publish", "Request")  # the whole catalog goes through Call
                }
            return self._calls[method]

    def _open(self) -> grpc.Channel:
        if self._credentials is None:
            channel = grpc.insecure_channel(self._address, options=_CHANNEL_OPTIONS)
        else:
            channel = grpc.secure_channel(self._address, self._credentials, options=_CHANNEL_OPTIONS)
        settled = threading.Event()
        states: list[grpc.ChannelConnectivity] = []

        def changed(state: grpc.ChannelConnectivity) -> None:
            if state in (grpc.ChannelConnectivity.READY, grpc.ChannelConnectivity.TRANSIENT_FAILURE):
                states.append(state)
                settled.set()

        try:
            channel.subscribe(changed, try_to_connect=True)
            in_time = settled.wait(self._connect_timeout)
            channel.unsubscribe(changed)
        except BaseException:
            channel.close()
            raise
        if in_time and states[0] is grpc.ChannelConnectivity.READY:
            return channel
        channel.close()
        if not in_time:
            raise SSDiskDBTimeoutError(f"connecting to {self._address} timed out")
        if self._credentials is None and _answers_http(self._address, self._connect_timeout):
            # grpcio on Linux fails the connection itself (no request is sent) when the
            # port speaks HTTP/1.1, so the hint must come from here as well.
            raise SSDiskDBConnectionError(_http_port_hint(self._address))
        secure = " with TLS" if self._credentials is not None else ""
        raise SSDiskDBConnectionError(f"cannot connect to {self._address}{secure}")

    def _translate(self, error: grpc.RpcError, read_only: bool) -> SSDiskDBError:
        code = error.code()
        message = (error.details() or code.name).replace(self._api_key, "<redacted>")
        if code is grpc.StatusCode.DEADLINE_EXCEEDED:
            return SSDiskDBTimeoutError("the server did not answer in time", outcome_unknown=not read_only)
        if code in (grpc.StatusCode.UNAUTHENTICATED, grpc.StatusCode.PERMISSION_DENIED):
            return AuthenticationError(message)
        if "http2 header with status: 404" in message or "Trying to connect an http1.x server" in message:
            return SSDiskDBConnectionError(_http_port_hint(self._address), outcome_unknown=False)
        if code in (grpc.StatusCode.UNAVAILABLE, grpc.StatusCode.CANCELLED, grpc.StatusCode.UNKNOWN):
            sent = not any(text in message for text in _NOT_SENT)
            return SSDiskDBConnectionError(
                f"the connection failed during the request: {message}", outcome_unknown=sent and not read_only
            )
        if code is grpc.StatusCode.INVALID_ARGUMENT:
            return OperationError(message, status=400)
        if code is grpc.StatusCode.RESOURCE_EXHAUSTED:
            return OperationError(message, status=413)
        return OperationError(message, status=500)


def _http_port_hint(address: str) -> str:
    return (
        f"{address} answers with HTTP, not gRPC. In SSDiskDB 1.0 ssdiskdb:// URLs use the gRPC port "
        '(8972 by default); pass transport="http" to use the HTTP port'
    )


def _answers_http(address: str, timeout: Optional[float]) -> bool:
    """Whether a plain-text port answers an HTTP/1.1 request (an SSDiskDB HTTP port given as gRPC)."""
    host, _, port = address.rpartition(":")
    try:
        with socket.create_connection((host.strip("[]"), int(port)), timeout=min(timeout or 2.0, 2.0)) as sock:
            sock.sendall(b"GET /health HTTP/1.1\r\nHost: " + host.encode() + b"\r\nConnection: close\r\n\r\n")
            return sock.recv(8).startswith(b"HTTP/1.")
    except (OSError, ValueError):
        return False
