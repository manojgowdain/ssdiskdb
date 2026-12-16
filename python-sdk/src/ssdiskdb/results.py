"""Result types and type aliases."""

from __future__ import annotations

from datetime import timedelta
from typing import Any, NamedTuple, Optional, Union

Milliseconds = Union[int, timedelta]
"""A duration: an integer number of milliseconds, or a ``timedelta``."""

ScoreBound = Union[int, float, str]
"""A sorted-set score bound: a number, ``"-inf"``, ``"+inf"``, or ``"(5"`` for "not 5 itself"."""


class ScanKeysResult(NamedTuple):
    """One page of keys. Pass ``cursor`` to the next call; ``"0"`` means the scan is complete."""

    cursor: str
    keys: list[str]


class ScanResult(NamedTuple):
    """One page of string keys with values. ``cursor`` is ``None`` after the last page."""

    cursor: Optional[str]
    entries: list[tuple[str, Any]]


class KeyEntry(NamedTuple):
    """A stored record. ``key`` is the storage key, with its type: ``s:name``, ``h:hash:field``, ..."""

    key: str
    value: Any
    expires_at: Optional[int] = None


class RateLimitResult(NamedTuple):
    """The answer of :meth:`SSDiskDB.rate_limit`. Times are whole milliseconds.

    ``retry_after`` is 0 when allowed, and -1 when ``cost`` is above ``burst`` (it can never succeed).
    ``reset_after`` is the time until the bucket is full again.
    """

    allowed: bool
    limit: int
    remaining: int
    retry_after: int
    reset_after: int


class KeyPage(NamedTuple):
    """One page of stored records. ``cursor`` is ``None`` after the last page."""

    cursor: Optional[str]
    entries: list[KeyEntry]


class StreamEntry(NamedTuple):
    """One entry of a stream."""

    id: str
    fields: dict[str, Any]


class AtomicResult(NamedTuple):
    """The outcome of ``atomic()``. When ``ok`` is false, nothing was written."""

    ok: bool
    results: list[Any]
    failed_check: Optional[int] = None
