package ssdiskdb

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

const urlFormat = "ssdiskdb://<api-key>@<host>[:<port>]/<server-id>"

// The server's HTTP and gRPC ports, for ssdiskdb+http(s):// and
// ssdiskdb+grpc:// URLs without one.
const (
	defaultHTTPPort = "8971"
	defaultGRPCPort = "8972"
)

// The rules are those of every 1.0 SDK. Nothing is percent-decoded: a server ID
// may be an IPv6 address with a zone ("fe80::1%eth0").
var (
	uriPattern        = regexp.MustCompile(`^ssdiskdb(\+grpc|\+http|\+https)?://([^@]+)@([^/?#]+)/([^/?#]+)(?:\?([^#]*))?$`)
	encryptionPattern = regexp.MustCompile(`^ssdiskdb(\+grpc)?\+encry://|[?&]key=`)
	httpPattern       = regexp.MustCompile(`^https?://`)
	headerPattern     = regexp.MustCompile(`^[\x20-\x7e]+$`)
	loopbackPattern   = regexp.MustCompile(`^(localhost|::1|127\.\d+\.\d+\.\d+)$`)
)

// target is where requests go and how they identify themselves.
type target struct {
	transport Transport
	apiKey    string
	serverID  string

	baseURL string // HTTP: http(s)://host:port, without a trailing slash

	host, port string // gRPC
	secure     bool   // gRPC over TLS
}

// parseURL reads a connection URL. apiKey and serverID, if not empty, replace
// those of the URL. Errors never repeat the URL, because it may hold the key.
func parseURL(raw, apiKey, serverID string, transport Transport) (target, error) {
	invalid := func(format string, args ...any) (target, error) {
		return target{}, fmt.Errorf("%w: %s", ErrInvalidConfig, fmt.Sprintf(format, args...))
	}
	switch transport {
	case "", GRPC, HTTP, HTTPS:
	default:
		return invalid("unknown transport %q; use GRPC, HTTP or HTTPS", string(transport))
	}
	if encryptionPattern.MatchString(raw) {
		return invalid("client-side encryption was removed from SSDiskDB; use %s, and TLS for data in transit", urlFormat)
	}

	var alias Transport // the transport that the URL itself names
	var authority, query string
	isURI := !httpPattern.MatchString(raw)
	if isURI {
		match := uriPattern.FindStringSubmatch(raw)
		if match == nil {
			return invalid("invalid connection URL; expected %s", urlFormat)
		}
		alias, authority, query = Transport(strings.TrimPrefix(match[1], "+")), match[3], match[5]
		if apiKey == "" {
			apiKey = match[2]
		}
		if serverID == "" {
			serverID = match[4]
		}
	} else {
		alias = Transport(raw[:strings.Index(raw, ":")])
	}
	if transport != "" && alias != "" && transport != alias {
		return invalid("transport %q disagrees with the URL's %q; use ssdiskdb:// with WithTransport", string(transport), string(alias))
	}
	if transport == "" {
		transport = alias
	}
	if transport == "" {
		transport = GRPC
	}
	tls, err := tlsOption(query)
	if err != nil {
		return invalid("%v", err)
	}
	if transport != GRPC && tls != nil {
		return invalid("tls is set by the transport: use WithTransport(HTTPS) or WithTransport(HTTP)")
	}

	if apiKey == "" {
		return invalid("an http:// or https:// URL needs WithAPIKey")
	}
	if serverID == "" {
		serverID = "Local"
	}
	if !headerPattern.MatchString(apiKey) || !headerPattern.MatchString(serverID) {
		return invalid("the API key and server ID must be printable ASCII")
	}

	base := raw
	if isURI {
		scheme := "http"
		if transport == HTTPS {
			scheme = "https"
		}
		base = scheme + "://" + authority
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Hostname() == "" || parsed.Port() == "0" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return invalid("invalid host in connection URL; expected %s", urlFormat)
	}
	result := target{transport: transport, apiKey: apiKey, serverID: serverID}
	port := parsed.Port()
	if transport != GRPC {
		if isURI && alias != "" && port == "" {
			// ssdiskdb+https:// keeps its 0.x default port.
			base = strings.TrimSuffix(base, ":") + ":" + defaultHTTPPort
		}
		result.baseURL = strings.TrimRight(base, "/")
		return result, nil
	}
	result.host, result.port = parsed.Hostname(), port
	switch {
	case alias == GRPC:
		if port == "" {
			result.port = defaultGRPCPort
		}
	case port == "":
		result.port, result.secure = "443", true
	default:
		result.secure = !loopbackPattern.MatchString(result.host)
	}
	if tls != nil {
		result.secure = *tls
	}
	return result, nil
}

// tlsOption reads the query of a connection URL; nil means that it does not say.
func tlsOption(query string) (*bool, error) {
	values, err := url.ParseQuery(query)
	if err != nil {
		return nil, fmt.Errorf("the options of the connection URL are not valid")
	}
	var tls *bool
	for name, given := range values {
		if name != "tls" {
			return nil, fmt.Errorf("unknown option %q in the connection URL (the only option is tls)", name)
		}
		var on bool
		switch given[len(given)-1] {
		case "true", "1":
			on = true
		case "false", "0":
		default:
			return nil, fmt.Errorf("tls must be true or false")
		}
		tls = &on
	}
	return tls, nil
}
