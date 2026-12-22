"""The asyncio client."""

from __future__ import annotations

import asyncio
import functools
from collections.abc import AsyncIterator, Coroutine
from types import TracebackType
from typing import TYPE_CHECKING, Any, Callable, ContextManager, Optional, Type, TypeVar

from .client import SSDiskDB
from .helpers import Election, Lock, Queue, Topic

if TYPE_CHECKING:
    from typing_extensions import Concatenate, ParamSpec

    P = ParamSpec("P")

T = TypeVar("T")
Self = TypeVar("Self", bound="AsyncSSDiskDB")


def _async(
    method: Callable[Concatenate[SSDiskDB, P], T],
) -> Callable[Concatenate[AsyncSSDiskDB, P], Coroutine[Any, Any, T]]:
    """The asyncio version of a synchronous method, with the same signature."""

    @functools.wraps(method)
    async def call(self: AsyncSSDiskDB, /, *args: P.args, **kwargs: P.kwargs) -> T:
        return await asyncio.to_thread(method, self._client, *args, **kwargs)

    return call


class AsyncSSDiskDB:
    """:class:`SSDiskDB` for asyncio: the same methods, to be awaited.

    Each call runs the synchronous client in the event loop's default thread
    pool (:func:`asyncio.to_thread`), so that pool limits how many run at once.
    Cancelling a call stops waiting for it; a request already sent still
    completes on the server.
    """

    def __init__(self, url: str, **options: Any) -> None:
        """The arguments are those of :class:`SSDiskDB`."""
        self._client = SSDiskDB(url, **options)

    @classmethod
    def from_url(cls: Type[Self], url: str, **options: Any) -> Self:
        """Create a client without contacting the server."""
        return cls(url, **options)

    @classmethod
    async def connect(cls: Type[Self], url: str, **options: Any) -> Self:
        """Create a client and check that the server is reachable and accepts the API key."""
        client = cls(url, **options)
        try:
            await client.handshake()
        except BaseException:
            await client.close()
            raise
        return client

    @property
    def server_version(self) -> Optional[str]:
        """See :attr:`SSDiskDB.server_version`."""
        return self._client.server_version

    async def __aenter__(self: Self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: Optional[Type[BaseException]],
        exc: Optional[BaseException],
        traceback: Optional[TracebackType],
    ) -> None:
        await self.close()

    async def scan_iter(
        self, *, match: Optional[str] = None, count: int = 100, type: Optional[str] = None
    ) -> AsyncIterator[str]:
        """Iterate over keys; see :meth:`SSDiskDB.scan_iter`."""
        cursor = "0"
        while True:
            cursor, keys = await self.scan_keys(cursor=cursor, match=match, count=count, type=type)
            for key in keys:
                yield key
            if cursor == "0":
                return

    async def scan_values_iter(self, *, prefix: str = "", limit: int = 500) -> AsyncIterator[tuple[str, Any]]:
        """Iterate over ``(key, value)`` of string keys; see :meth:`SSDiskDB.scan_values_iter`."""
        cursor: Optional[str] = None
        while True:
            cursor, entries = await self.scan(prefix=prefix, limit=limit, cursor=cursor)
            for entry in entries:
                yield entry
            if cursor is None:
                return

    close = _async(SSDiskDB.close)
    execute = _async(SSDiskDB.execute)

    # Pub/sub
    publish = _async(SSDiskDB.publish)
    request = _async(SSDiskDB.request)

    # Queues, topics, locks: the helper objects are synchronous (their workers
    # run in threads); call their blocking methods with asyncio.to_thread.
    def queue(self, name: str) -> Queue:
        """See :meth:`SSDiskDB.queue`."""
        return self._client.queue(name)

    def topic(self, name: str) -> Topic:
        """See :meth:`SSDiskDB.topic`."""
        return self._client.topic(name)

    def lock(self, name: str, **options: Any) -> Lock:
        """See :meth:`SSDiskDB.lock`."""
        return self._client.lock(name, **options)

    def with_lock(self, name: str, **options: Any) -> ContextManager[dict[str, Any]]:
        """See :meth:`SSDiskDB.with_lock`."""
        return self._client.with_lock(name, **options)

    def elect_leader(self, group: str, **options: Any) -> Election:
        """See :meth:`SSDiskDB.elect_leader`."""
        return self._client.elect_leader(group, **options)

    # Connection and monitoring
    handshake = _async(SSDiskDB.handshake)
    heartbeat = _async(SSDiskDB.heartbeat)
    stats = _async(SSDiskDB.stats)

    # Strings and keys
    get = _async(SSDiskDB.get)
    set = _async(SSDiskDB.set)
    setnx = _async(SSDiskDB.setnx)
    getset = _async(SSDiskDB.getset)
    append = _async(SSDiskDB.append)
    strlen = _async(SSDiskDB.strlen)
    delete = _async(SSDiskDB.delete)
    unlink = _async(SSDiskDB.unlink)
    exists = _async(SSDiskDB.exists)
    expire = _async(SSDiskDB.expire)
    pexpire = _async(SSDiskDB.pexpire)
    expireat = _async(SSDiskDB.expireat)
    ttl = _async(SSDiskDB.ttl)
    pttl = _async(SSDiskDB.pttl)
    persist = _async(SSDiskDB.persist)
    type = _async(SSDiskDB.type)
    rename = _async(SSDiskDB.rename)
    renamenx = _async(SSDiskDB.renamenx)
    keys = _async(SSDiskDB.keys)
    scan_keys = _async(SSDiskDB.scan_keys)
    scan = _async(SSDiskDB.scan)
    randomkey = _async(SSDiskDB.randomkey)
    dbsize = _async(SSDiskDB.dbsize)
    mget = _async(SSDiskDB.mget)
    mset = _async(SSDiskDB.mset)
    msetnx = _async(SSDiskDB.msetnx)
    mdelete = _async(SSDiskDB.mdelete)
    batch = _async(SSDiskDB.batch)
    get_all_keys = _async(SSDiskDB.get_all_keys)
    get_all_keys_page = _async(SSDiskDB.get_all_keys_page)

    # Counters
    incr = _async(SSDiskDB.incr)
    decr = _async(SSDiskDB.decr)
    incrby = _async(SSDiskDB.incrby)
    decrby = _async(SSDiskDB.decrby)

    # Hashes
    hset = _async(SSDiskDB.hset)
    hget = _async(SSDiskDB.hget)
    hdel = _async(SSDiskDB.hdel)
    hgetall = _async(SSDiskDB.hgetall)
    hmget = _async(SSDiskDB.hmget)
    hmset = _async(SSDiskDB.hmset)
    hexists = _async(SSDiskDB.hexists)
    hlen = _async(SSDiskDB.hlen)
    hkeys = _async(SSDiskDB.hkeys)
    hvals = _async(SSDiskDB.hvals)
    hincrby = _async(SSDiskDB.hincrby)

    # Sorted sets
    zset = _async(SSDiskDB.zset)
    zget = _async(SSDiskDB.zget)
    zscore = _async(SSDiskDB.zscore)
    zdel = _async(SSDiskDB.zdel)
    zrem = _async(SSDiskDB.zrem)
    zrange = _async(SSDiskDB.zrange)
    zrevrange = _async(SSDiskDB.zrevrange)
    zrangebyscore = _async(SSDiskDB.zrangebyscore)
    zrevrangebyscore = _async(SSDiskDB.zrevrangebyscore)
    zrank = _async(SSDiskDB.zrank)
    zrevrank = _async(SSDiskDB.zrevrank)
    zcard = _async(SSDiskDB.zcard)
    zcount = _async(SSDiskDB.zcount)
    zincrby = _async(SSDiskDB.zincrby)
    zremrangebyscore = _async(SSDiskDB.zremrangebyscore)

    # Conditional writes
    atomic = _async(SSDiskDB.atomic)
    cas = _async(SSDiskDB.cas)
    rate_limit = _async(SSDiskDB.rate_limit)

    # Lists
    lpush = _async(SSDiskDB.lpush)
    rpush = _async(SSDiskDB.rpush)
    lpop = _async(SSDiskDB.lpop)
    rpop = _async(SSDiskDB.rpop)
    lrange = _async(SSDiskDB.lrange)
    llen = _async(SSDiskDB.llen)
    lindex = _async(SSDiskDB.lindex)

    # Sets
    sadd = _async(SSDiskDB.sadd)
    srem = _async(SSDiskDB.srem)
    smembers = _async(SSDiskDB.smembers)
    sismember = _async(SSDiskDB.sismember)
    scard = _async(SSDiskDB.scard)

    # Bits
    setbit = _async(SSDiskDB.setbit)
    getbit = _async(SSDiskDB.getbit)
    bitcount = _async(SSDiskDB.bitcount)
    bitop = _async(SSDiskDB.bitop)
    bitfield = _async(SSDiskDB.bitfield)

    # Exact-member sets (the server's "pf" commands count exactly)
    pfadd = _async(SSDiskDB.pfadd)
    pfcount = _async(SSDiskDB.pfcount)
    pfmerge = _async(SSDiskDB.pfmerge)

    # Geospatial
    geoadd = _async(SSDiskDB.geoadd)
    geodist = _async(SSDiskDB.geodist)
    geosearch = _async(SSDiskDB.geosearch)

    # Streams
    xadd = _async(SSDiskDB.xadd)
    xrange = _async(SSDiskDB.xrange)
    xread = _async(SSDiskDB.xread)

    # JSON documents
    jsonset = _async(SSDiskDB.jsonset)
    jsonget = _async(SSDiskDB.jsonget)
    jsondel = _async(SSDiskDB.jsondel)

    # Administration
    flush = _async(SSDiskDB.flush)
    flushall = _async(SSDiskDB.flushall)
