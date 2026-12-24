"""Python client for SSDiskDB."""

from ._wire import MISSING
from .async_client import AsyncSSDiskDB
from .client import SSDiskDB
from .errors import (
    AuthenticationError,
    ConfigurationError,
    OperationError,
    SSDiskDBConnectionError,
    SSDiskDBError,
    SSDiskDBTimeoutError,
)
from .helpers import Election, Lock, LockTaken, Queue, Topic, TopicGroup, Worker
from .results import AtomicResult, KeyEntry, KeyPage, RateLimitResult, ScanKeysResult, ScanResult, StreamEntry

__version__ = "1.0.0rc1"

connect = SSDiskDB.connect

__all__ = [
    "MISSING",
    "AsyncSSDiskDB",
    "AtomicResult",
    "AuthenticationError",
    "ConfigurationError",
    "Election",
    "KeyEntry",
    "KeyPage",
    "Lock",
    "LockTaken",
    "OperationError",
    "Queue",
    "RateLimitResult",
    "SSDiskDB",
    "SSDiskDBConnectionError",
    "SSDiskDBError",
    "SSDiskDBTimeoutError",
    "ScanKeysResult",
    "ScanResult",
    "StreamEntry",
    "Topic",
    "TopicGroup",
    "Worker",
    "connect",
]
