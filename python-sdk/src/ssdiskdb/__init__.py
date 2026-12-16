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
from .results import AtomicResult, KeyEntry, KeyPage, RateLimitResult, ScanKeysResult, ScanResult, StreamEntry

__version__ = "0.2.0"

connect = SSDiskDB.connect

__all__ = [
    "MISSING",
    "AsyncSSDiskDB",
    "AtomicResult",
    "AuthenticationError",
    "ConfigurationError",
    "KeyEntry",
    "KeyPage",
    "OperationError",
    "RateLimitResult",
    "SSDiskDB",
    "SSDiskDBConnectionError",
    "SSDiskDBError",
    "SSDiskDBTimeoutError",
    "ScanKeysResult",
    "ScanResult",
    "StreamEntry",
    "connect",
]
