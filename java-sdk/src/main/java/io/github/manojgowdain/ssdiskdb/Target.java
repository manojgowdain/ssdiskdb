package io.github.manojgowdain.ssdiskdb;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Where requests go and how they identify themselves; read by the rules of every 1.0 SDK. */
record Target(Transport transport, boolean secure, String host, int port, String path, String apiKey, String serverId) {
    private static final String FORMAT = "ssdiskdb://<api-key>@<host>[:<port>]/<server-id>";
    // Nothing is percent-decoded: a server ID may be an IPv6 address with a zone.
    private static final Pattern URI = Pattern.compile("ssdiskdb(\\+grpc|\\+http|\\+https)?://([^@]+)@([^/?#]+)/([^/?#]+)(?:\\?([^#]*))?");
    private static final Pattern WEB = Pattern.compile("(https?)://([^/?#@]+)(/[^?#]*)?");
    private static final Pattern ADDRESS = Pattern.compile("(\\[[0-9a-fA-F:.]+]|[A-Za-z0-9._-]+)(?::([0-9]{1,5}))?");
    private static final Pattern LOOPBACK = Pattern.compile("localhost|\\[::1]|127(\\.[0-9]{1,3}){3}");
    private static final Pattern PRINTABLE = Pattern.compile("[ -~]+");
    // The server's ports, for URLs of the 0.x forms without one.
    private static final int HTTP_PORT = 8971;
    private static final int GRPC_PORT = 8972;

    static Target parse(String url, Transport wanted, String apiKey, String serverId) {
        if (url.matches("(?s)[a-z+]+\\+encry://.*") || url.contains("?key=") || url.contains("&key=")) {
            throw new IllegalArgumentException("client-side encryption was removed from SSDiskDB; use " + FORMAT + ", and TLS for data in transit");
        }
        Matcher uri = URI.matcher(url);
        Matcher web = WEB.matcher(url);
        boolean isUri = uri.matches();
        if (!isUri && !web.matches()) {
            // The URL is not repeated because it may hold the API key.
            throw new IllegalArgumentException("invalid connection URL; expected " + FORMAT);
        }
        String form = isUri ? uri.group(1) : "+" + web.group(1);
        Transport named = form == null ? null : Transport.valueOf(form.substring(1).toUpperCase(java.util.Locale.ROOT));
        if (wanted != null && named != null && wanted != named) {
            throw new IllegalArgumentException("transport " + wanted + " disagrees with the connection URL; use ssdiskdb:// with the transport option");
        }
        Transport transport = wanted != null ? wanted : named != null ? named : Transport.GRPC;
        String key = apiKey != null ? apiKey : isUri ? uri.group(2) : null;
        String id = serverId != null ? serverId : isUri ? uri.group(4) : "Local";
        if (key == null) {
            throw new IllegalArgumentException("an http:// or https:// URL needs the apiKey option");
        }
        if (!PRINTABLE.matcher(key).matches() || !PRINTABLE.matcher(id).matches()) {
            throw new IllegalArgumentException("the API key and server ID must be printable ASCII");
        }
        Matcher address = ADDRESS.matcher(isUri ? uri.group(3) : web.group(2));
        Integer port = address.matches() && address.group(2) != null ? Integer.valueOf(address.group(2)) : null;
        if (!address.matches() || (port != null && (port < 1 || port > 65535))) {
            throw new IllegalArgumentException("invalid host or port in the connection URL; expected " + FORMAT);
        }
        String host = address.group(1);
        Boolean tls = isUri ? tls(uri.group(5)) : null;
        boolean secure;
        int defaultPort;
        if (transport != Transport.GRPC) {
            if (tls != null) {
                throw new IllegalArgumentException("tls is set by the transport: use HTTPS or HTTP");
            }
            secure = transport == Transport.HTTPS;
            // ssdiskdb+https:// keeps its 0.x default port; elsewhere a missing port means what it means on the web.
            defaultPort = isUri && named != null ? HTTP_PORT : secure ? 443 : 80;
        } else if (named != null) {
            secure = Boolean.TRUE.equals(tls);
            defaultPort = GRPC_PORT;
        } else {
            // No port is a public TLS endpoint, a port on this computer is plaintext.
            secure = tls != null ? tls : port == null || !LOOPBACK.matcher(host).matches();
            defaultPort = 443;
        }
        String path = isUri || web.group(3) == null ? "" : web.group(3).replaceAll("/+$", "");
        return new Target(transport, secure, host, port != null ? port : defaultPort, path, key, id);
    }

    private static Boolean tls(String query) {
        Boolean tls = null;
        for (String option : query == null ? new String[0] : query.split("&")) {
            if (option.isEmpty()) {
                continue;
            }
            tls = switch (option) {
                case "tls=true", "tls=1" -> true;
                case "tls=false", "tls=0" -> false;
                default -> throw new IllegalArgumentException("the only option of a connection URL is tls=true or tls=false");
            };
        }
        return tls;
    }

    String address() {
        return host + ":" + port;
    }

    /** A message of the server or a library, without the API key. */
    String redact(String message) {
        return message == null ? "" : message.replace(apiKey, "<redacted>");
    }

    @Override
    public String toString() {
        return transport + " " + address() + "/" + serverId;
    }
}
