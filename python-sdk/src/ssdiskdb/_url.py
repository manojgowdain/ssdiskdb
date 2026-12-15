"""Connection URL parsing."""

from __future__ import annotations

import re
from typing import NamedTuple, Optional
from urllib.parse import urlsplit

from .errors import ConfigurationError

_FORMAT = "ssdiskdb://<api-key>@<host>:<port>/<server-id>"
# The same rule as the Node.js client. Nothing is percent-decoded: a server ID
# may be an IPv6 address with a zone ("fe80::1%eth0").
_URI = re.compile(r"(ssdiskdb|ssdiskdb\+https)://([^@]+)@([^/]+)/([^?#]+)")


# The server's default HTTP port, for ssdiskdb URLs without one.
_DEFAULT_PORT = 8971


class Target(NamedTuple):
    secure: bool
    host: str
    port: int
    path: str
    api_key: str
    server_id: str


def parse_url(url: str, api_key: Optional[str] = None, server_id: Optional[str] = None) -> Target:
    if re.match(r"ssdiskdb\+grpc(\+encry)?://", url):
        raise ConfigurationError(
            f"ssdiskdb+grpc:// URLs are not supported: this client speaks HTTP. Use {_FORMAT} with the server's HTTP port"
        )
    if re.match(r"ssdiskdb\+encry://", url) or re.search(r"[?&]key=", url):
        raise ConfigurationError(f"client-side encryption was removed from SSDiskDB. Use {_FORMAT}, and TLS for data in transit")

    if re.match(r"https?://", url):
        base = url
        default_port = 443 if url.startswith("https:") else 80
    else:
        match = _URI.fullmatch(url)
        if not match:
            # The URL is not repeated in the message because it may hold the API key.
            raise ConfigurationError(f"invalid connection URL; expected {_FORMAT}")
        scheme, url_key, host, url_server = match.groups()
        default_port = _DEFAULT_PORT
        base = ("https://" if scheme.endswith("+https") else "http://") + host
        api_key = api_key or url_key
        server_id = server_id or url_server

    if not api_key:
        raise ConfigurationError("an api_key is required with an http:// or https:// URL")
    server_id = server_id or "Local"
    for name, value in (("API key", api_key), ("server ID", server_id)):
        if not re.fullmatch(r"[\x20-\x7e\xa0-\xff]+", value):
            raise ConfigurationError(f"the {name} has characters that an HTTP header cannot carry")

    try:
        parts = urlsplit(base)
        port = parts.port
    except ValueError as error:
        raise ConfigurationError(f"invalid host in connection URL: {error}") from None
    if not parts.hostname or parts.username is not None or parts.query or parts.fragment:
        raise ConfigurationError(f"invalid host in connection URL; expected {_FORMAT}")
    secure = parts.scheme == "https"
    return Target(secure, parts.hostname, port or default_port, parts.path.rstrip("/"), api_key, server_id)
