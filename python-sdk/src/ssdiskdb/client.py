"""The synchronous client."""

from __future__ import annotations

import ssl
from collections.abc import Iterable, Iterator, Mapping
from datetime import datetime, timedelta, timezone
from types import TracebackType
from typing import Any, ContextManager, Literal, Optional, Type, TypeVar, Union, overload

from ._grpc import GrpcTransport
from ._transport import HttpTransport
from ._url import TransportName, parse_url
from ._wire import MissingType
from .errors import ConfigurationError
from .helpers import Election, Lock, Queue, Topic, with_lock
from .results import (
    AtomicResult,
    KeyEntry,
    KeyPage,
    Milliseconds,
    RateLimitResult,
    ScanKeysResult,
    ScanResult,
    ScoreBound,
    StreamEntry,
)

Self = TypeVar("Self", bound="SSDiskDB")
Entries = Union[Mapping[str, Any], Iterable[tuple[str, Any]]]
GeoUnit = Literal["m", "km", "mi"]

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
# Names used in batch() and atomic() dicts, and what the server calls them.
_OPERATION_FIELDS = {
    "type": "type",
    "key": "key",
    "field": "field",
    "value": "value",
    "by": "by",
    "ttl_ms": "ttl",
    "keep_ttl": "keepTtl",
}
_CHECK_FIELDS = {"key": "key", "field": "field", "exists": "exists", "equals": "equals"}


class SSDiskDB:
    """A client for one SSDiskDB server and one server ID (namespace).

    Safe to share between threads. Values are JSON types (``None``, ``bool``,
    ``int``, ``float``, ``str``, ``list``, ``dict``) or ``bytes``. Reading a
    missing key returns ``None``.

    Creating a client does not contact the server; :meth:`connect` and
    :meth:`handshake` do.
    """

    def __init__(
        self,
        url: str,
        *,
        transport: Optional[TransportName] = None,
        api_key: Optional[str] = None,
        server_id: Optional[str] = None,
        timeout: Optional[float] = 30.0,
        connect_timeout: Optional[float] = 5.0,
        max_idle_connections: int = 10,
        ssl_context: Optional[ssl.SSLContext] = None,
        root_certificates: Optional[bytes] = None,
        private_key: Optional[bytes] = None,
        certificate_chain: Optional[bytes] = None,
    ) -> None:
        """
        :param url: ``ssdiskdb://<api-key>@<host>[:<port>]/<server-id>``. Without a port it is
            TLS on 443; with one, TLS except on this computer. ``?tls=true`` or
            ``?tls=false`` overrides that. An ``http(s)://`` URL needs ``api_key``.
        :param transport: ``"grpc"`` (the default for ``ssdiskdb://``; port 8972), or
            ``"http"`` or ``"https"`` for the HTTP API (port 8971).
        :param timeout: seconds to wait for the answer of a call, ``None`` for no limit.
        :param connect_timeout: seconds to wait for a new connection.
        :param max_idle_connections: HTTP only: connections kept open for reuse.
        :param ssl_context: HTTPS only: for example ``ssl.create_default_context(cafile=...)``.
        :param root_certificates: gRPC only: PEM certificates to trust, for a private CA.
        :param private_key: gRPC only: PEM private key of a client certificate.
        :param certificate_chain: gRPC only: PEM client certificate.
        """
        target = parse_url(url, api_key, server_id, transport)
        self._transport: Union[GrpcTransport, HttpTransport]
        certificates = (root_certificates, private_key, certificate_chain)
        if target.grpc:
            if ssl_context is not None:
                raise ConfigurationError("ssl_context is for HTTPS; with gRPC pass root_certificates instead")
            if (private_key is None) != (certificate_chain is None):
                raise ConfigurationError("private_key and certificate_chain go together")
            if not target.secure and any(item is not None for item in certificates):
                raise ConfigurationError("certificates need TLS: add ?tls=true to the connection URL")
            self._transport = GrpcTransport(
                target,
                timeout=timeout,
                connect_timeout=connect_timeout,
                root_certificates=root_certificates,
                private_key=private_key,
                certificate_chain=certificate_chain,
            )
        else:
            if any(item is not None for item in certificates):
                raise ConfigurationError("root_certificates and client certificates are for gRPC; with HTTPS pass ssl_context")
            self._transport = HttpTransport(
                target,
                timeout=timeout,
                connect_timeout=connect_timeout,
                max_idle_connections=max_idle_connections,
                ssl_context=ssl_context,
            )

    @classmethod
    def from_url(cls: Type[Self], url: str, **options: Any) -> Self:
        """Create a client without contacting the server. Options are those of the constructor."""
        return cls(url, **options)

    @classmethod
    def connect(cls: Type[Self], url: str, **options: Any) -> Self:
        """Create a client and check that the server is reachable and accepts the API key."""
        client = cls(url, **options)
        try:
            client.handshake()
        except BaseException:
            client.close()
            raise
        return client

    def close(self) -> None:
        """Close the connections. The client cannot be used afterwards."""
        self._transport.close()

    def __enter__(self: Self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: Optional[Type[BaseException]],
        exc: Optional[BaseException],
        traceback: Optional[TracebackType],
    ) -> None:
        self.close()

    # A read may be repeated on a new connection after a failure; a write never is.

    def _read(self, action: str, *args: Any) -> Any:
        return self._transport.call(action, args, read_only=True)

    def _write(self, action: str, *args: Any) -> Any:
        return self._transport.call(action, args, read_only=False)

    def execute(self, action: str, *args: Any) -> Any:
        """Call a server operation by its own name with positional arguments, and return its raw result.

        For operations newer than this client. Always treated as a write.
        """
        return self._write(action, *args)

    # -- Connection and monitoring ------------------------------------------------

    def handshake(self) -> None:
        """Check that the server is reachable and accepts the API key and server ID."""
        self._transport.handshake()

    @property
    def server_version(self) -> Optional[str]:
        """The server's version, known after :meth:`connect` or :meth:`handshake`; ``None`` from a server before 1.0."""
        return self._transport.server_version

    def heartbeat(self) -> None:
        """Mark this client as active in the server's dashboard. Nothing else depends on it."""
        self._transport.heartbeat()

    def stats(self) -> dict[str, Any]:
        """Counters and latencies of the whole server, not only of this namespace."""
        return dict(self._read("stats"))

    # -- Strings and keys ---------------------------------------------------------

    def get(self, key: str) -> Any:
        """The value of a string key, or ``None``. A stored ``None`` looks the same; :meth:`exists` tells them apart."""
        return self._read("get", key)

    @overload
    def set(
        self,
        key: str,
        value: Any,
        *,
        ttl_ms: Optional[Milliseconds] = ...,
        nx: bool = ...,
        xx: bool = ...,
        keep_ttl: bool = ...,
        get: Literal[False] = ...,
    ) -> bool: ...
    @overload
    def set(
        self,
        key: str,
        value: Any,
        *,
        ttl_ms: Optional[Milliseconds] = ...,
        nx: bool = ...,
        xx: bool = ...,
        keep_ttl: bool = ...,
        get: Literal[True],
    ) -> Any: ...
    def set(
        self,
        key: str,
        value: Any,
        *,
        ttl_ms: Optional[Milliseconds] = None,
        nx: bool = False,
        xx: bool = False,
        keep_ttl: bool = False,
        get: bool = False,
    ) -> Any:
        """Store a value. Returns ``False`` when ``nx`` or ``xx`` stopped the write.

        :param ttl_ms: expire after this many milliseconds. Without it the key never
            expires, even if it had an expiry before (see ``keep_ttl``).
        :param nx: write only if the key does not exist.
        :param xx: write only if the key exists.
        :param keep_ttl: keep the key's current expiry.
        :param get: return the previous value (or ``None``) instead.
        """
        flags = {"nx": nx, "xx": xx, "keepTtl": keep_ttl, "get": get}
        options = {**_ttl(ttl_ms), **{name: True for name, wanted in flags.items() if wanted}}
        result = self._write("set", key, value, options)
        return result if get else bool(result)

    def setnx(self, key: str, value: Any, *, ttl_ms: Optional[Milliseconds] = None) -> bool:
        """Store a value only if the key does not exist."""
        return bool(self._write("setnx", key, value, _ttl(ttl_ms)))

    def getset(self, key: str, value: Any, *, ttl_ms: Optional[Milliseconds] = None) -> Any:
        """Store a value and return the previous one."""
        return self._write("getset", key, value, _ttl(ttl_ms))

    def append(self, key: str, value: str) -> int:
        """Append to a string value; returns the new length in UTF-8 bytes."""
        return int(self._write("append", key, value))

    def strlen(self, key: str) -> int:
        """The length of a string value in UTF-8 bytes, 0 if it is missing."""
        return int(self._read("strlen", key))

    def delete(self, key: str, *, type: Optional[str] = None) -> bool:
        """Delete a key of any type (``del`` on the server). True if it existed.

        :param type: delete only this type of the key: ``string``, ``hash``, ``zset``,
            ``list``, ``set``, ``pf``, ``geo``, ``stream`` or ``json``.
        """
        return bool(self._write("del", key, *_optional(type=type)))

    def unlink(self, key: str, *, type: Optional[str] = None) -> bool:
        """The same as :meth:`delete`."""
        return bool(self._write("unlink", key, *_optional(type=type)))

    def exists(self, key: str) -> bool:
        """True if the key exists as any type."""
        return bool(self._read("exists", key))

    def expire(self, key: str, ttl_ms: Milliseconds) -> bool:
        """Expire a key after ``ttl_ms`` milliseconds (not seconds). False if it does not exist."""
        return bool(self._write("expire", key, _ms(ttl_ms)))

    def pexpire(self, key: str, ttl_ms: Milliseconds) -> bool:
        """The same as :meth:`expire`."""
        return bool(self._write("pexpire", key, _ms(ttl_ms)))

    def expireat(self, key: str, when: Union[int, datetime]) -> bool:
        """Expire a key at a time: a timezone-aware ``datetime``, or milliseconds since the epoch."""
        return bool(self._write("expireat", key, _timestamp(when)))

    def ttl(self, key: str) -> int:
        """Milliseconds until the key expires; -1 if it never does, -2 if it does not exist."""
        return int(self._read("ttl", key))

    def pttl(self, key: str) -> int:
        """The same as :meth:`ttl`."""
        return int(self._read("pttl", key))

    def persist(self, key: str) -> bool:
        """Remove a key's expiry. True if it had one."""
        return bool(self._write("persist", key))

    def type(self, key: str) -> str:
        """The key's type (see :meth:`delete` for the names), or ``"none"``."""
        return str(self._read("type", key))

    def rename(self, key: str, new_key: str) -> None:
        """Rename a key, replacing ``new_key``. Raises ``OperationError`` if it does not exist."""
        self._write("rename", key, new_key)

    def renamenx(self, key: str, new_key: str) -> bool:
        """Rename a key unless ``new_key`` exists."""
        return bool(self._write("renamenx", key, new_key))

    def keys(self, pattern: str = "*") -> list[str]:
        """Every key matching a glob pattern (``*`` and ``?``). For many keys prefer :meth:`scan_iter`."""
        return list(self._read("keys", pattern))

    def scan_keys(
        self, *, cursor: str = "0", match: Optional[str] = None, count: int = 100, type: Optional[str] = None
    ) -> ScanKeysResult:
        """One page of keys, about ``count`` of them. See :meth:`scan_iter`."""
        options = {"cursor": cursor, "match": match, "count": count, "type": type}
        page = self._read("scanKeys", _without_none(options))
        return ScanKeysResult(page["cursor"], page["keys"])

    def scan_iter(self, *, match: Optional[str] = None, count: int = 100, type: Optional[str] = None) -> Iterator[str]:
        """Iterate over keys, fetching about ``count`` per request.

        Keys created or deleted meanwhile may or may not appear. A key that exists
        as two types appears twice.
        """
        cursor = "0"
        while True:
            cursor, keys = self.scan_keys(cursor=cursor, match=match, count=count, type=type)
            yield from keys
            if cursor == "0":
                return

    def scan(self, *, prefix: str = "", limit: int = 100, cursor: Optional[str] = None) -> ScanResult:
        """One page of string keys and their values, in key order. See :meth:`scan_values_iter`."""
        page = self._read("scan", _without_none({"prefix": prefix, "limit": limit, "cursor": cursor}))
        return ScanResult(page.get("cursor"), [(entry["key"], entry.get("value")) for entry in page["entries"]])

    def scan_values_iter(self, *, prefix: str = "", limit: int = 500) -> Iterator[tuple[str, Any]]:
        """Iterate over ``(key, value)`` of string keys with a prefix, fetching ``limit`` per request."""
        cursor: Optional[str] = None
        while True:
            cursor, entries = self.scan(prefix=prefix, limit=limit, cursor=cursor)
            yield from entries
            if cursor is None:
                return

    def randomkey(self) -> Optional[str]:
        """A random key, or ``None`` if there are none."""
        key = self._read("randomkey")
        return None if key is None else str(key)

    def dbsize(self) -> int:
        """The number of keys in this namespace."""
        return int(self._read("dbsize"))

    def mget(self, keys: Iterable[str]) -> list[Any]:
        """The values of several string keys, ``None`` for the missing ones."""
        return list(self._read("mget", _strings(keys, "keys")))

    def mset(self, entries: Entries, *, ttl_ms: Optional[Milliseconds] = None) -> int:
        """Store several string keys in one atomic write. ``ttl_ms`` applies to each. Returns how many were stored."""
        return int(self._write("mset", _mset_entries(entries, ttl_ms)))

    def msetnx(self, entries: Entries, *, ttl_ms: Optional[Milliseconds] = None) -> bool:
        """Store several string keys only if none of them exists."""
        return bool(self._write("msetnx", _mset_entries(entries, ttl_ms)))

    def mdelete(self, keys: Iterable[str]) -> int:
        """Delete several *string* keys in one write. Returns the number of distinct keys given, existing or not."""
        return int(self._write("mdelete", _strings(keys, "keys")))

    def batch(self, operations: Iterable[Mapping[str, Any]]) -> int:
        """Apply string-key writes in one atomic batch; returns how many.

        Each is ``{"type": "set", "key": ..., "value": ..., "ttl_ms": ...}`` (``ttl_ms``
        is optional) or ``{"type": "delete", "key": ...}``.
        """
        return int(self._write("batch", [_fields(operation, _OPERATION_FIELDS) for operation in operations]))

    def get_all_keys(self) -> list[KeyEntry]:
        """Every stored record of this namespace in one answer, by storage key. Prefer :meth:`get_all_keys_page`."""
        return [_key_entry(entry) for entry in self._read("getAllKeys")]

    def get_all_keys_page(
        self,
        *,
        cursor: Optional[str] = None,
        limit: int = 100,
        search: Optional[str] = None,
        type: Optional[str] = None,
    ) -> KeyPage:
        """One page of stored records of every type (a hash is one record per field).

        :param limit: 1 to 500.
        :param type: ``string``, ``hash``, ``zset``, ``list``, ``set``, ``exact-set``,
            ``geospatial``, ``stream`` or ``json``.
        """
        options = {"cursor": cursor, "limit": limit, "search": search, "type": type}
        page = self._read("getAllKeysPage", _without_none(options))
        return KeyPage(page.get("cursor"), [_key_entry(entry) for entry in page["entries"]])

    # -- Counters -----------------------------------------------------------------

    def incr(self, key: str, amount: int = 1) -> int:
        """Add to an integer counter (missing counts as 0); returns the new value."""
        return int(self._write("incr", key, amount))

    def decr(self, key: str, amount: int = 1) -> int:
        """Subtract from an integer counter; returns the new value."""
        return int(self._write("decr", key, amount))

    def incrby(self, key: str, amount: int) -> int:
        """The same as :meth:`incr`."""
        return int(self._write("incrby", key, amount))

    def decrby(self, key: str, amount: int) -> int:
        """The same as :meth:`decr`."""
        return int(self._write("decrby", key, amount))

    # -- Hashes -------------------------------------------------------------------

    def hset(self, name: str, field: str, value: Any, *, ttl_ms: Optional[Milliseconds] = None) -> None:
        """Store one hash field. Each field has its own expiry."""
        self._write("hset", name, field, value, _ttl(ttl_ms))

    def hget(self, name: str, field: str) -> Any:
        """One hash field, or ``None``."""
        return self._read("hget", name, field)

    def hdel(self, name: str, field: str) -> bool:
        """Delete one hash field. True if it existed."""
        return bool(self._write("hdel", name, field))

    def hgetall(self, name: str) -> dict[str, Any]:
        """The whole hash, empty if it does not exist."""
        return dict(self._read("hgetall", name))

    def hmget(self, name: str, fields: Iterable[str]) -> list[Any]:
        """Several hash fields, ``None`` for the missing ones."""
        return list(self._read("hmget", name, _strings(fields, "fields")))

    def hmset(self, name: str, values: Mapping[str, Any], *, ttl_ms: Optional[Milliseconds] = None) -> int:
        """Store several hash fields in one atomic write; returns how many."""
        return int(self._write("hmset", name, values, _ttl(ttl_ms)))

    def hexists(self, name: str, field: str) -> bool:
        """True if the hash has this field."""
        return bool(self._read("hexists", name, field))

    def hlen(self, name: str) -> int:
        """The number of fields."""
        return int(self._read("hlen", name))

    def hkeys(self, name: str) -> list[str]:
        """The field names."""
        return list(self._read("hkeys", name))

    def hvals(self, name: str) -> list[Any]:
        """The field values."""
        return list(self._read("hvals", name))

    def hincrby(self, name: str, field: str, amount: int = 1) -> int:
        """Add to an integer hash field; returns the new value."""
        return int(self._write("hincrby", name, field, amount))

    # -- Sorted sets --------------------------------------------------------------

    def zset(self, name: str, member: str, score: float, *, ttl_ms: Optional[Milliseconds] = None) -> None:
        """Add a member or change its score. Each member has its own expiry."""
        self._write("zset", name, member, score, _ttl(ttl_ms))

    def zget(self, name: str, member: str) -> Optional[float]:
        """The member's score, or ``None``."""
        return _float_or_none(self._read("zget", name, member))

    def zscore(self, name: str, member: str) -> Optional[float]:
        """The same as :meth:`zget`."""
        return _float_or_none(self._read("zscore", name, member))

    def zdel(self, name: str, member: str) -> bool:
        """Remove a member. True if it existed."""
        return bool(self._write("zdel", name, member))

    def zrem(self, name: str, member: str) -> bool:
        """The same as :meth:`zdel`."""
        return bool(self._write("zrem", name, member))

    @overload
    def zrange(self, name: str, start: int, stop: int, *, with_scores: Literal[False] = ...) -> list[str]: ...
    @overload
    def zrange(self, name: str, start: int, stop: int, *, with_scores: Literal[True]) -> list[tuple[str, float]]: ...
    def zrange(self, name: str, start: int, stop: int, *, with_scores: bool = False) -> Any:
        """Members by rank, lowest score first; both ends inclusive, negative counts from the end.

        With ``with_scores``, a list of ``(member, score)``.
        """
        return _members(self._read("zrange", name, start, stop, {"withScores": with_scores}), with_scores)

    @overload
    def zrevrange(self, name: str, start: int, stop: int, *, with_scores: Literal[False] = ...) -> list[str]: ...
    @overload
    def zrevrange(self, name: str, start: int, stop: int, *, with_scores: Literal[True]) -> list[tuple[str, float]]: ...
    def zrevrange(self, name: str, start: int, stop: int, *, with_scores: bool = False) -> Any:
        """Members by rank, highest score first."""
        return _members(self._read("zrevrange", name, start, stop, {"withScores": with_scores}), with_scores)

    @overload
    def zrangebyscore(
        self,
        name: str,
        min: ScoreBound,
        max: ScoreBound,
        *,
        offset: int = ...,
        count: Optional[int] = ...,
        with_scores: Literal[False] = ...,
    ) -> list[str]: ...
    @overload
    def zrangebyscore(
        self,
        name: str,
        min: ScoreBound,
        max: ScoreBound,
        *,
        offset: int = ...,
        count: Optional[int] = ...,
        with_scores: Literal[True],
    ) -> list[tuple[str, float]]: ...
    def zrangebyscore(
        self,
        name: str,
        min: ScoreBound,
        max: ScoreBound,
        *,
        offset: int = 0,
        count: Optional[int] = None,
        with_scores: bool = False,
    ) -> Any:
        """Members with ``min <= score <= max``, lowest first."""
        options = _without_none({"offset": offset, "count": count, "withScores": with_scores})
        return _members(self._read("zrangebyscore", name, min, max, options), with_scores)

    @overload
    def zrevrangebyscore(
        self,
        name: str,
        max: ScoreBound,
        min: ScoreBound,
        *,
        offset: int = ...,
        count: Optional[int] = ...,
        with_scores: Literal[False] = ...,
    ) -> list[str]: ...
    @overload
    def zrevrangebyscore(
        self,
        name: str,
        max: ScoreBound,
        min: ScoreBound,
        *,
        offset: int = ...,
        count: Optional[int] = ...,
        with_scores: Literal[True],
    ) -> list[tuple[str, float]]: ...
    def zrevrangebyscore(
        self,
        name: str,
        max: ScoreBound,
        min: ScoreBound,
        *,
        offset: int = 0,
        count: Optional[int] = None,
        with_scores: bool = False,
    ) -> Any:
        """Members with ``min <= score <= max``, highest first. Note the order: ``max`` before ``min``."""
        options = _without_none({"offset": offset, "count": count, "withScores": with_scores})
        return _members(self._read("zrevrangebyscore", name, max, min, options), with_scores)

    def zrank(self, name: str, member: str) -> Optional[int]:
        """The 0-based rank by ascending score, or ``None``."""
        return _int_or_none(self._read("zrank", name, member))

    def zrevrank(self, name: str, member: str) -> Optional[int]:
        """The 0-based rank by descending score, or ``None``."""
        return _int_or_none(self._read("zrevrank", name, member))

    def zcard(self, name: str) -> int:
        """The number of members."""
        return int(self._read("zcard", name))

    def zcount(self, name: str, min: ScoreBound, max: ScoreBound) -> int:
        """The number of members with ``min <= score <= max``."""
        return int(self._read("zcount", name, min, max))

    def zincrby(self, name: str, member: str, amount: float) -> float:
        """Add to a member's score (a missing member starts at 0); returns the new score."""
        return float(self._write("zincrby", name, member, amount))

    def zremrangebyscore(self, name: str, min: ScoreBound, max: ScoreBound) -> int:
        """Remove the members with ``min <= score <= max``; returns how many."""
        return int(self._write("zremrangebyscore", name, min, max))

    # -- Conditional writes -------------------------------------------------------

    def atomic(
        self, operations: Iterable[Mapping[str, Any]], *, checks: Iterable[Mapping[str, Any]] = ()
    ) -> AtomicResult:
        """Apply all operations, or none of them if a check fails.

        Operations: ``{"type": "set", "key", "value"}`` (optional ``ttl_ms``, ``keep_ttl``),
        ``{"type": "delete", "key"}``, ``{"type": "incr", "key"}`` (optional ``by``),
        ``{"type": "hset", "key", "field", "value"}`` (optional ``ttl_ms``),
        ``{"type": "hdel", "key", "field"}``, ``{"type": "hincrby", "key", "field"}`` (optional ``by``).

        Checks: ``{"key", "equals": value}`` or ``{"key", "exists": bool}``, with an
        optional ``field`` for a hash field.
        """
        request = {
            "checks": [_fields(check, _CHECK_FIELDS) for check in checks],
            "operations": [_fields(operation, _OPERATION_FIELDS) for operation in operations],
        }
        result = self._write("atomic", request)
        return AtomicResult(result["ok"], result["results"], result.get("failedCheck"))

    def cas(
        self, key: str, expected: Union[Any, MissingType], value: Any, *, ttl_ms: Optional[Milliseconds] = None
    ) -> bool:
        """Store ``value`` only if the key currently equals ``expected``; True if it was stored.

        Pass :data:`ssdiskdb.MISSING` as ``expected`` to require that the key does not
        exist; ``None`` means a stored ``None``.
        """
        return bool(self._write("cas", key, expected, value, _ttl(ttl_ms)))

    def rate_limit(
        self, key: str, *, limit: int, period_ms: Milliseconds, burst: Optional[int] = None, cost: int = 1
    ) -> RateLimitResult:
        """Count a request against a token-bucket limit of ``limit`` requests per ``period_ms``.

        :param burst: most requests at once; defaults to ``limit``.
        :param cost: how many requests this one counts as; 0 checks without counting.

        A refused call changes nothing. Needs a server with rate limiting (0.5.1 or later);
        an older one answers with an :class:`OperationError` ("Unknown operation").
        """
        options: dict[str, Any] = {"limit": limit, "period": _ms(period_ms)}
        if burst is not None:
            options["burst"] = burst
        if cost != 1:
            options["cost"] = cost
        answer = self._write("rateLimit", key, options)
        return RateLimitResult(
            allowed=bool(answer["allowed"]),
            limit=answer["limit"],
            remaining=answer["remaining"],
            retry_after=answer["retryAfter"],
            reset_after=answer["resetAfter"],
        )

    # -- Lists --------------------------------------------------------------------

    def lpush(self, name: str, *values: Any) -> int:
        """Put values at the head, one after the other (the last one ends up first); returns the length."""
        return int(self._write("lpush", name, values))

    def rpush(self, name: str, *values: Any) -> int:
        """Put values at the tail; returns the length."""
        return int(self._write("rpush", name, values))

    def lpop(self, name: str) -> Any:
        """Remove and return the first value, ``None`` if the list is empty."""
        return self._write("lpop", name)

    def rpop(self, name: str) -> Any:
        """Remove and return the last value, ``None`` if the list is empty."""
        return self._write("rpop", name)

    def lrange(self, name: str, start: int, stop: int) -> list[Any]:
        """Values from ``start`` to ``stop``, both inclusive; negative counts from the end."""
        return list(self._read("lrange", name, start, stop))

    def llen(self, name: str) -> int:
        """The length of the list."""
        return int(self._read("llen", name))

    def lindex(self, name: str, index: int) -> Any:
        """The value at an index, or ``None``."""
        return self._read("lindex", name, index)

    # -- Sets ---------------------------------------------------------------------

    def sadd(self, name: str, *values: Any) -> int:
        """Add members; returns how many were new."""
        return int(self._write("sadd", name, values))

    def srem(self, name: str, *values: Any) -> int:
        """Remove members; returns how many existed."""
        return int(self._write("srem", name, values))

    def smembers(self, name: str) -> list[Any]:
        """The members, as a list because they may be unhashable."""
        return list(self._read("smembers", name))

    def sismember(self, name: str, value: Any) -> bool:
        """True if the value is a member."""
        return bool(self._read("sismember", name, value))

    def scard(self, name: str) -> int:
        """The number of members."""
        return int(self._read("scard", name))

    # -- Bits ---------------------------------------------------------------------

    def setbit(self, key: str, offset: int, value: Literal[0, 1]) -> int:
        """Set one bit of a string key; returns the previous bit."""
        return int(self._write("setbit", key, offset, value))

    def getbit(self, key: str, offset: int) -> int:
        """One bit of a string key."""
        return int(self._read("getbit", key, offset))

    def bitcount(self, key: str) -> int:
        """The number of bits that are 1."""
        return int(self._read("bitcount", key))

    def bitop(self, operation: Literal["AND", "OR", "XOR"], destination: str, *keys: str) -> int:
        """Combine string keys bit by bit into ``destination``; returns its length in bytes."""
        return int(self._write("bitop", operation, destination, keys))

    def bitfield(
        self, key: str, operations: Iterable[Union[tuple[str, int], tuple[str, int, int]]]
    ) -> list[Optional[int]]:
        """Run single-bit operations: ``("GET", offset)``, ``("SET", offset, bit)`` or ``("INCRBY", offset, amount)``.

        Unlike in Redis, each operation works on one bit, not on an integer field.
        """
        names = ("operation", "offset", "value")
        return list(self._write("bitfield", key, [dict(zip(names, operation)) for operation in operations]))

    # -- Exact-member sets (the server's "pf" commands count exactly) -------------

    def pfadd(self, key: str, *values: Any) -> bool:
        """Add values; True if any was new."""
        return bool(self._write("pfadd", key, values))

    def pfcount(self, *keys: str) -> int:
        """The number of distinct values in the keys together."""
        return int(self._read("pfcount", keys))

    def pfmerge(self, destination: str, *sources: str) -> int:
        """Add the values of ``sources`` to ``destination``; returns its number of values."""
        return int(self._write("pfmerge", destination, sources))

    # -- Geospatial ---------------------------------------------------------------

    def geoadd(self, key: str, entries: Iterable[tuple[float, float, str]]) -> int:
        """Add places as ``(longitude, latitude, member)``; returns how many were new."""
        names = ("longitude", "latitude", "member")
        return int(self._write("geoadd", key, [dict(zip(names, entry)) for entry in entries]))

    def geodist(self, key: str, first: str, second: str, unit: GeoUnit = "m") -> Optional[float]:
        """The distance between two members, or ``None`` if one is missing."""
        return _float_or_none(self._read("geodist", key, first, second, unit))

    # -- Queues, topics, locks, pub/sub (1.0) ---------------------------------------

    def queue(self, name: str) -> Queue:
        """A job queue: ``db.queue("emails").add({...})``, ``.process(handler, concurrency=4)``."""
        return Queue(self, name)

    def topic(self, name: str) -> Topic:
        """An event topic: a stream with consumer groups (``.group("billing").consume(handler)``)."""
        return Topic(self, name)

    def lock(self, name: str, **options: Any) -> Lock:
        """A distributed lock with fencing tokens; options ``ttl``, ``limit``, ``mode``, ``owner``."""
        return Lock(self, name, **options)

    def with_lock(self, name: str, **options: Any) -> ContextManager[dict[str, Any]]:
        """``with db.with_lock("invoice-42") as lease:`` holds the lock, renewing it, for the block."""
        return with_lock(self, name, **options)

    def elect_leader(self, group: str, **options: Any) -> Election:
        """Campaign for leader of ``group`` until ``stop()``; ``.is_leader`` tells the state."""
        return Election(self, group, **options)

    def publish(self, subject: str, message: Union[str, bytes]) -> int:
        """Publish on a subject; returns how many subscribers received it."""
        payload = message.encode("utf-8") if isinstance(message, str) else bytes(message)
        return self._transport.publish(subject, payload)

    def request(self, subject: str, message: Union[str, bytes], *, timeout_ms: int = 5000) -> bytes:
        """Send a request to a subject and wait for one reply."""
        payload = message.encode("utf-8") if isinstance(message, str) else bytes(message)
        return self._transport.request_reply(subject, payload, timeout_ms)

    def geosearch(self, key: str, longitude: float, latitude: float, radius: float, unit: GeoUnit = "m") -> list[str]:
        """The members within a radius, not sorted by distance."""
        return list(self._read("geosearch", key, longitude, latitude, radius, unit))

    # -- Streams ------------------------------------------------------------------

    def xadd(self, key: str, fields: Mapping[str, Any], *, id: str = "*") -> str:
        """Append an entry; returns its ID."""
        return str(self._write("xadd", key, fields, id))

    def xrange(self, key: str, start: str = "-", end: str = "+", *, count: Optional[int] = None) -> list[StreamEntry]:
        """Entries from ``start`` to ``end``, both inclusive unless prefixed with ``(``."""
        limit = () if count is None else (count,)
        return _stream_entries(self._read("xrange", key, start, end, *limit))

    def xread(self, streams: Mapping[str, str], *, count: Optional[int] = None) -> dict[str, list[StreamEntry]]:
        """Entries after the given ID of each stream. Never waits; streams without new entries are left out."""
        limit = () if count is None else (count,)
        return {stream["key"]: _stream_entries(stream["entries"]) for stream in self._read("xread", streams, *limit)}

    # -- JSON documents -----------------------------------------------------------

    def jsonset(self, key: str, value: Any, path: str = "$") -> None:
        """Store a JSON document, or the part of it at a dotted path such as ``$.user.name``."""
        self._write("jsonset", key, value, path)

    def jsonget(self, key: str, path: str = "$") -> Any:
        """A JSON document or a part of it, ``None`` if missing."""
        return self._read("jsonget", key, path)

    def jsondel(self, key: str, path: str = "$") -> bool:
        """Delete a JSON document or a part of it. True if it existed."""
        return bool(self._write("jsondel", key, path))

    # -- Administration -----------------------------------------------------------

    def flush(self) -> None:
        """Delete every key of this namespace. Other namespaces are not touched."""
        self._write("flush")

    def flushall(self) -> None:
        """The same as :meth:`flush`."""
        self._write("flushall")


def _ms(duration: Milliseconds) -> int:
    if isinstance(duration, timedelta):
        return duration // timedelta(milliseconds=1)
    return duration


def _ttl(ttl_ms: Optional[Milliseconds]) -> dict[str, int]:
    return {} if ttl_ms is None else {"ttl": _ms(ttl_ms)}


def _timestamp(when: Union[int, datetime]) -> int:
    if not isinstance(when, datetime):
        return when
    if when.tzinfo is None:
        raise ValueError("the datetime needs a timezone, for example datetime.now(timezone.utc)")
    return _ms(when - _EPOCH)


def _without_none(options: Mapping[str, Any]) -> dict[str, Any]:
    return {name: value for name, value in options.items() if value is not None}


def _optional(**options: Any) -> tuple[dict[str, Any], ...]:
    """A trailing options argument, left out when nothing is set."""
    given = _without_none(options)
    return (given,) if given else ()


def _strings(values: Iterable[str], label: str) -> list[str]:
    if isinstance(values, (str, bytes)):
        raise TypeError(f"{label} must be an iterable of str, not a single string")
    return list(values)


def _mset_entries(entries: Entries, ttl_ms: Optional[Milliseconds]) -> list[dict[str, Any]]:
    pairs = entries.items() if isinstance(entries, Mapping) else entries
    return [{"key": key, "value": value, **_ttl(ttl_ms)} for key, value in pairs]


def _fields(item: Mapping[str, Any], names: Mapping[str, str]) -> dict[str, Any]:
    """Rename the keys of a batch or atomic dict. The server ignores unknown names, so they are refused here."""
    unknown = [name for name in item if name not in names]
    if unknown:
        raise ValueError(f"unknown field {unknown[0]!r}; expected some of {', '.join(names)}")
    return {names[name]: _ms(value) if name == "ttl_ms" else value for name, value in item.items()}


def _key_entry(entry: Mapping[str, Any]) -> KeyEntry:
    return KeyEntry(entry["key"], entry.get("value"), entry.get("expiresAt"))


def _stream_entries(entries: Iterable[Mapping[str, Any]]) -> list[StreamEntry]:
    return [StreamEntry(entry["id"], entry["fields"]) for entry in entries]


def _members(result: list[Any], with_scores: bool) -> list[Any]:
    return [(entry["member"], float(entry["score"])) for entry in result] if with_scores else result


def _int_or_none(value: Any) -> Optional[int]:
    return None if value is None else int(value)


def _float_or_none(value: Any) -> Optional[float]:
    return None if value is None else float(value)
