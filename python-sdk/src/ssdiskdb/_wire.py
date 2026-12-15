"""The tagged JSON wire format of the HTTP RPC endpoint.

JSON has no ``undefined`` and no bytes. Both travel as objects with the
reserved key ``$ssdb``; a user's dict that itself has that key is wrapped, so it
cannot be mistaken for a tag.
"""

from __future__ import annotations

import base64
import enum
import math
from collections.abc import Mapping
from typing import Any

TAG = "$ssdb"

# JavaScript numbers are doubles: larger integers would be stored rounded.
MAX_SAFE_INTEGER = 2**53 - 1


class MissingType(enum.Enum):
    """The type of :data:`MISSING`."""

    MISSING = "MISSING"

    def __repr__(self) -> str:
        return "ssdiskdb.MISSING"


MISSING = MissingType.MISSING
"""Stands for "no value" where ``None`` means a stored null; see ``SSDiskDB.cas``."""


def encode(value: Any) -> Any:
    """Turn a Python value into its JSON-compatible wire form."""
    if value is MISSING:
        return {TAG: "undefined"}
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        if abs(value) > MAX_SAFE_INTEGER:
            raise ValueError(f"integer {value} does not fit in 53 bits and would be rounded; store it as a string")
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"{value} cannot be stored: JSON has no NaN or infinity")
        return value
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {TAG: "buffer", "base64": base64.b64encode(value).decode("ascii")}
    if isinstance(value, (list, tuple)):
        return [encode(item) for item in value]
    if isinstance(value, Mapping):
        encoded = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise TypeError(f"dict keys must be str, not {type(key).__name__}")
            if item is not MISSING:
                encoded[key] = encode(item)
        return {TAG: "object", "value": encoded} if TAG in value else encoded
    raise TypeError(f"cannot store a value of type {type(value).__name__}; use JSON types or bytes")


def decode(value: Any) -> Any:
    """Turn a parsed wire value back into Python. ``undefined`` becomes ``None``."""
    if isinstance(value, list):
        return [decode(item) for item in value]
    if not isinstance(value, dict):
        return value
    tag = value.get(TAG)
    if tag == "undefined":
        return None
    if tag == "buffer" and isinstance(value.get("base64"), str):
        return base64.b64decode(value["base64"])
    if tag == "object" and isinstance(value.get("value"), dict):
        value = value["value"]
    return {key: decode(item) for key, item in value.items()}
