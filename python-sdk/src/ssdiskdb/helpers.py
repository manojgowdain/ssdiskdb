"""Job queues, event topics, locks and leader election (step 12.9).

Thin layers over the server's 1.0 operations (``queueAdd``, ``xreadgroup``,
``lockAcquire``, ...), so they work the same over gRPC and HTTP. Get them from
a client: ``db.queue("emails")``, ``db.topic("orders")``, ``db.lock("x")``.
"""

from __future__ import annotations

import secrets
import threading
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from datetime import datetime
from typing import TYPE_CHECKING, Any, Callable, Optional, Union

from .errors import OperationError
from .results import StreamEntry

if TYPE_CHECKING:
    from .client import SSDiskDB


def _name(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(4)}"


def _maybe_dict(value: Any) -> Optional[dict[str, Any]]:
    return None if value is None else dict(value)


def _clean(options: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in options.items() if value is not None}


class Worker:
    """A loop started by ``process()`` or ``consume()``; ``stop()`` ends it."""

    def __init__(self, target: Callable[[threading.Event], None], threads: int) -> None:
        self._stop = threading.Event()
        self._threads = [threading.Thread(target=target, args=(self._stop,), daemon=True) for _ in range(max(1, threads))]
        for thread in self._threads:
            thread.start()

    def stop(self, timeout: Optional[float] = None) -> None:
        """Stop taking new work and wait for the work in hand to finish."""
        self._stop.set()
        for thread in self._threads:
            thread.join(timeout)


# -- Queues --------------------------------------------------------------------


class Queue:
    """A job queue. Jobs are dicts with ``id``, ``data``, ``state``, ``attemptsMade``, ..."""

    def __init__(self, db: SSDiskDB, name: str) -> None:
        self._db = db
        self.name = name

    def add(
        self,
        data: Any,
        *,
        delay: Optional[int] = None,
        priority: Optional[int] = None,
        attempts: Optional[int] = None,
        backoff: Union[int, Mapping[str, Any], None] = None,
        job_id: Optional[str] = None,
        repeat: Optional[Mapping[str, Any]] = None,
    ) -> str:
        """Add a job; returns its ID (or the repeat key). Times are in milliseconds."""
        options = _clean(
            {"delay": delay, "priority": priority, "attempts": attempts, "backoff": backoff, "jobId": job_id, "repeat": repeat}
        )
        return str(self._db.execute("queueAdd", self.name, data, options))

    def reserve(self, worker: str, *, count: int = 1, visibility: int = 30_000, block: Optional[int] = None) -> list[dict[str, Any]]:
        """Take up to ``count`` ready jobs, each held for ``visibility`` ms; ``block`` waits for one."""
        options = _clean({"count": count, "visibility": visibility, "block": block})
        return list(self._db.execute("queueReserve", self.name, worker, options))

    def ack(self, id: str, result: Any = None) -> bool:
        args = (self.name, id) if result is None else (self.name, id, result)
        return bool(self._db.execute("queueAck", *args))

    def fail(self, id: str, error: str) -> Optional[str]:
        """Fail this attempt: returns the job's new state, or None if it was not active."""
        state = self._db.execute("queueFail", self.name, id, error)
        return None if state is None else str(state)

    def extend(self, id: str, ms: int) -> bool:
        return bool(self._db.execute("queueExtend", self.name, id, ms))

    def progress(self, id: str, value: Any) -> None:
        self._db.execute("queueProgress", self.name, id, value)

    def get(self, id: str) -> Optional[dict[str, Any]]:
        return _maybe_dict(self._db.execute("queueGet", self.name, id))

    def list(self, state: str, *, start: int = 0, count: int = 100) -> list[dict[str, Any]]:
        return list(self._db.execute("queueList", self.name, state, {"start": start, "count": count}))

    def counts(self) -> dict[str, Any]:
        return dict(self._db.execute("queueCounts", self.name))

    def pause(self) -> None:
        self._db.execute("queuePause", self.name)

    def resume(self) -> None:
        self._db.execute("queueResume", self.name)

    def rate_limit(self, max: Optional[int], per: Optional[int] = None) -> None:
        """At most ``max`` job starts per ``per`` ms; ``rate_limit(None)`` removes the limit."""
        self._db.execute("queueRateLimit", self.name, None if max is None else {"max": max, "per": per})

    def retry(self, id: str) -> bool:
        return bool(self._db.execute("queueRetry", self.name, id))

    def remove(self, id: str) -> bool:
        return bool(self._db.execute("queueRemove", self.name, id))

    def delete(self) -> bool:
        return bool(self._db.execute("queueDelete", self.name))

    def process(
        self,
        handler: Callable[[dict[str, Any]], Any],
        *,
        concurrency: int = 1,
        visibility: int = 30_000,
        worker: Optional[str] = None,
        block: int = 5_000,
        on_error: Optional[Callable[[BaseException], None]] = None,
    ) -> Worker:
        """Run ``handler(job)`` in ``concurrency`` threads: its return value acks the job, an exception fails it."""
        name = worker or _name("worker")

        def loop(stop: threading.Event) -> None:
            while not stop.is_set():
                try:
                    jobs = self.reserve(name, count=1, visibility=visibility, block=block)
                except Exception as error:  # noqa: BLE001 - reported, then retried
                    if on_error:
                        on_error(error)
                    stop.wait(1)
                    continue
                for job in jobs:
                    try:
                        result = handler(job)
                    except Exception as error:  # noqa: BLE001 - the job fails, the loop goes on
                        self.fail(job["id"], str(error))
                        continue
                    self.ack(job["id"], result)

        return Worker(loop, concurrency)


# -- Topics --------------------------------------------------------------------


class TopicGroup:
    """A consumer group of a topic."""

    def __init__(self, db: SSDiskDB, topic: str, name: str) -> None:
        self._db = db
        self.topic = topic
        self.name = name

    def create(self, start: str = "$") -> bool:
        """Create the group reading from ``start`` (``"$"`` new entries, ``"0-0"`` all); False if it exists."""
        try:
            return bool(self._db.execute("xgroupCreate", self.topic, self.name, start, {"mkstream": True}))
        except OperationError as error:
            if "BUSYGROUP" in str(error):
                return False
            raise

    def read(self, consumer: str, *, count: int = 10, block: Optional[int] = None, id: str = ">") -> list[StreamEntry]:
        options = _clean({"count": count, "block": block})
        result = self._db.execute("xreadgroup", self.name, consumer, {self.topic: id}, options)
        entries = result[0]["entries"] if result else []
        return [StreamEntry(entry["id"], entry["fields"]) for entry in entries]

    def ack(self, *ids: str) -> int:
        return int(self._db.execute("xack", self.topic, self.name, list(ids)))

    def pending(self) -> dict[str, Any]:
        return dict(self._db.execute("xpending", self.topic, self.name))

    def set_position(self, start: Union[str, int, datetime]) -> None:
        """Replay from a time (datetime or ms), an ID, ``"0-0"`` (all) or ``"$"`` (only new)."""
        self._db.execute("xgroupSetId", self.topic, self.name, _entry_id(start))

    def destroy(self) -> bool:
        return bool(self._db.execute("xgroupDestroy", self.topic, self.name))

    def consume(
        self,
        handler: Callable[[StreamEntry], Any],
        *,
        consumer: Optional[str] = None,
        count: int = 10,
        block: int = 5_000,
        auto_ack: bool = True,
        create: bool = True,
        on_error: Optional[Callable[[BaseException], None]] = None,
    ) -> Worker:
        """Run ``handler(entry)`` for each new entry in a thread, acking it afterwards."""
        name = consumer or _name("consumer")
        if create:
            self.create()

        def loop(stop: threading.Event) -> None:
            while not stop.is_set():
                try:
                    entries = self.read(name, count=count, block=block)
                except Exception as error:  # noqa: BLE001
                    if on_error:
                        on_error(error)
                    stop.wait(1)
                    continue
                for entry in entries:
                    try:
                        handler(entry)
                    except Exception as error:  # noqa: BLE001 - left pending for a retry
                        if on_error:
                            on_error(error)
                        continue
                    if auto_ack:
                        self.ack(entry.id)

        return Worker(loop, 1)


class Topic:
    """An event topic: a stream with consumer groups."""

    def __init__(self, db: SSDiskDB, name: str) -> None:
        self._db = db
        self.name = name

    def publish(self, fields: Mapping[str, Any]) -> str:
        return str(self._db.execute("xadd", self.name, dict(fields)))

    def range(self, start: str = "-", end: str = "+", *, count: Optional[int] = None) -> list[StreamEntry]:
        return self._db.xrange(self.name, start, end, count=count)

    def replay(self, since: Union[int, datetime], *, count: Optional[int] = None) -> list[StreamEntry]:
        """Entries from a point in time (datetime or ms) onwards."""
        return self.range(_entry_id(since), "+", count=count)

    def length(self) -> int:
        return int(self._db.execute("xlen", self.name))

    def groups(self) -> list[dict[str, Any]]:
        return list(self._db.execute("xinfoGroups", self.name))

    def group(self, name: str) -> TopicGroup:
        return TopicGroup(self._db, self.name, name)


def _entry_id(point: Union[str, int, datetime]) -> str:
    if isinstance(point, str):
        return point
    ms = int(point.timestamp() * 1000) if isinstance(point, datetime) else int(point)
    return f"{ms}-0"


# -- Locks ---------------------------------------------------------------------


class LockTaken(Exception):
    """``with db.with_lock(...)``: the lock stayed taken for the whole wait."""


class Lock:
    """A distributed lock (or semaphore, with ``limit``) with fencing tokens."""

    def __init__(self, db: SSDiskDB, name: str, *, ttl: int = 30_000, limit: Optional[int] = None, mode: Optional[str] = None, owner: Optional[str] = None) -> None:
        self._db = db
        self.name = name
        self.owner = owner or _name("owner")
        self.ttl = ttl
        self._options = _clean({"ttl": ttl, "limit": limit, "mode": mode})

    def acquire(self, wait: int = 0) -> Optional[dict[str, Any]]:
        """Take the lock, waiting up to ``wait`` ms. Returns ``{"token", "expiresAt"}`` or None."""
        options = {**self._options, **({"block": wait} if wait > 0 else {})}
        return _maybe_dict(self._db.execute("lockAcquire", self.name, self.owner, options))

    def renew(self, ttl: Optional[int] = None) -> Optional[dict[str, Any]]:
        return _maybe_dict(self._db.execute("lockRenew", self.name, self.owner, ttl or self.ttl))

    def release(self) -> bool:
        return bool(self._db.execute("lockRelease", self.name, self.owner))

    def is_valid(self, token: int) -> bool:
        return bool(self._db.execute("lockValid", self.name, token))

    def info(self) -> dict[str, Any]:
        return dict(self._db.execute("lockInfo", self.name))


@contextmanager
def with_lock(db: SSDiskDB, name: str, *, wait: int = 10_000, ttl: int = 30_000, **options: Any) -> Iterator[dict[str, Any]]:
    """Hold a lock for a ``with`` block, renewing it in a thread. Yields the lease."""
    lock = Lock(db, name, ttl=ttl, **options)
    lease = lock.acquire(wait)
    if lease is None:
        raise LockTaken(f'lock "{name}" is held by someone else (waited {wait} ms)')
    stop = threading.Event()

    def renew() -> None:
        while not stop.wait(max(0.05, ttl / 3000)):
            try:
                lock.renew()
            except Exception:  # noqa: BLE001,S110 - the next renewal tries again
                pass

    thread = threading.Thread(target=renew, daemon=True)
    thread.start()
    try:
        yield lease
    finally:
        stop.set()
        thread.join()
        try:
            lock.release()
        except Exception:  # noqa: BLE001,S110 - the lease runs out on its own
            pass


class Election:
    """Campaigns for leader of a group in a thread until ``stop()``."""

    def __init__(self, db: SSDiskDB, group: str, *, candidate: Optional[str] = None, ttl: int = 15_000) -> None:
        self._db = db
        self.group = group
        self.candidate = candidate or _name("candidate")
        self._ttl = ttl
        self._lease: Optional[dict[str, Any]] = None
        self._stop = threading.Event()
        self._campaign()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    @property
    def is_leader(self) -> bool:
        return self._lease is not None

    @property
    def token(self) -> Optional[int]:
        return None if self._lease is None else int(self._lease["token"])

    def _campaign(self) -> None:
        try:
            self._lease = self._db.execute("leaderElect", self.group, self.candidate, {"ttl": self._ttl})
        except Exception:  # noqa: BLE001 - unreachable: assume we are not leader
            self._lease = None

    def _loop(self) -> None:
        while not self._stop.wait(max(0.05, self._ttl / 3000)):
            self._campaign()

    def stop(self) -> None:
        """Stop campaigning and step down."""
        self._stop.set()
        self._thread.join()
        if self._lease is not None:
            self._db.execute("leaderResign", self.group, self.candidate)
        self._lease = None
