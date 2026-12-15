"""Exceptions raised by the client. All of them derive from :class:`SSDiskDBError`."""

from __future__ import annotations


class SSDiskDBError(Exception):
    """Base class for every error raised by this package."""


class ConfigurationError(SSDiskDBError, ValueError):
    """The connection URL or a client option is not valid."""


class SSDiskDBConnectionError(SSDiskDBError):
    """The server could not be reached, or the connection failed during a request.

    ``outcome_unknown`` is true when a write was (or may have been) sent but no
    answer arrived: the server may or may not have applied it. The client never
    repeats such a write; decide in your code whether repeating it is safe.
    """

    def __init__(self, message: str, *, outcome_unknown: bool = False) -> None:
        super().__init__(message)
        self.outcome_unknown = outcome_unknown


class SSDiskDBTimeoutError(SSDiskDBConnectionError):
    """Connecting, or waiting for the answer, took longer than the timeout."""


class AuthenticationError(SSDiskDBError):
    """The server refused the API key or server ID."""


class OperationError(SSDiskDBError):
    """The server refused or failed the operation.

    ``status`` is the HTTP status: 400 for a mistake in the request, 500 for
    everything else (for example a wrong key type in storage, or a server in
    read-only mode).
    """

    def __init__(self, message: str, *, status: int) -> None:
        super().__init__(message)
        self.status = status
