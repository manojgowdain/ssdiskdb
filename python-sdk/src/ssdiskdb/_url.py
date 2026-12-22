"""Connection URL parsing. The rules are those of every 1.0 SDK."""

from __future__ import annotations

import re
from typing import Literal, NamedTuple, Optional
from urllib.parse import parse_qsl, urlsplit

from .errors import ConfigurationError

TransportName = Literal["grpc", "http", "https"]

_FORMAT = "ssdiskdb://<api-key>@<host>[:<port>]/<server-id>"
# Nothing is percent-decoded: a server ID may be an IPv6 address with a zone ("fe80::1%eth0").
_URI = re.compile(r"ssdiskdb(\+grpc|\+http|\+https)?://([^@]+)@([^/?#]+)/([^/?#]+)(?:\?([^#]*))?")
_LOOPBACK = re.compile(r"localhost|::1|127\.\d+\.\d+\.\d+")

# The server's HTTP and gRPC ports, for ssdiskdb+http(s):// and ssdiskdb+grpc:// URLs without one.
_HTTP_PORT = 8971
_GRPC_PORT = 8972


class Target(NamedTuple):
    grpc: bool
    secure: bool
    host: str
    port: int
    path: str
    api_key: str
    server_id: str


def parse_url(
    url: str, api_key: Optional[str] = None, server_id: Optional[str] = None, transport: Optional[str] = None
) -> Target:
    if transport not in (None, "grpc", "http", "https"):
        raise ConfigurationError(f'transport must be "grpc", "http" or "https", not {transport!r}')
    if re.match(r"ssdiskdb(\+grpc)?\+encry://", url) or re.search(r"[?&]key=", url):
        raise ConfigurationError(f"client-side encryption was removed from SSDiskDB. Use {_FORMAT}, and TLS for data in transit")

    tls: Optional[bool] = None
    alias = None
    from_uri = not re.match(r"https?://", url)
    if from_uri:
        match = _URI.fullmatch(url)
        if not match:
            # The URL is not repeated in the message because it may hold the API key.
            raise ConfigurationError(f"invalid connection URL; expected {_FORMAT}")
        suffix, url_key, authority, url_server, query = match.groups()
        api_key = api_key or url_key
        server_id = server_id or url_server
        alias = suffix[1:] if suffix else None
        tls = _tls_option(query or "")
        base = f"//{authority}"
    else:
        alias = url[: url.index(":")]
        base = url
    if transport and alias and transport != alias:
        scheme = f"ssdiskdb+{alias}" if from_uri else alias
        raise ConfigurationError(f'transport "{transport}" disagrees with {scheme}://; use ssdiskdb:// with transport')
    chosen = transport or alias or "grpc"

    if not api_key:
        raise ConfigurationError("an api_key is required with an http:// or https:// URL")
    server_id = server_id or "Local"
    # gRPC metadata is ASCII; an HTTP header also carries Latin-1.
    allowed = r"[\x20-\x7e]+" if chosen == "grpc" else r"[\x20-\x7e\xa0-\xff]+"
    for name, value in (("API key", api_key), ("server ID", server_id)):
        if not re.fullmatch(allowed, value):
            raise ConfigurationError(f"the {name} has characters that an HTTP header cannot carry")

    try:
        parts = urlsplit(base)
        port = parts.port
    except ValueError as error:
        raise ConfigurationError(f"invalid host in connection URL: {error}") from None
    host = parts.hostname
    if not host or port == 0 or parts.username is not None or parts.query or parts.fragment:
        raise ConfigurationError(f"invalid host in connection URL; expected {_FORMAT}")

    if chosen != "grpc":
        if tls is not None:
            raise ConfigurationError('tls is set by the transport: use transport="https" or "http"')
        secure = chosen == "https"
        # ssdiskdb+https:// keeps its 0.x default port; elsewhere a missing port means what it means on the web.
        default = _HTTP_PORT if from_uri and alias else (443 if secure else 80)
        return Target(False, secure, host, port or default, parts.path.rstrip("/"), api_key, server_id)
    if alias:
        secure = bool(tls)
        port = port or _GRPC_PORT
    else:
        secure = tls if tls is not None else not (port and _LOOPBACK.fullmatch(host))
        port = port or 443
    return Target(True, secure, host, port, "", api_key, server_id)


def _tls_option(query: str) -> Optional[bool]:
    tls: Optional[bool] = None
    for name, value in parse_qsl(query, keep_blank_values=True):
        if name != "tls":
            raise ConfigurationError(f'unknown option "{name}" in the connection URL (the only option is tls)')
        if value not in ("true", "1", "false", "0"):
            raise ConfigurationError("tls must be true or false")
        tls = value in ("true", "1")
    return tls
