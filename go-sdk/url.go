package ssdiskdb

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

const urlFormat = "ssdiskdb://<api-key>@<host>:<port>/<server-id>"

// defaultPort is the server's default HTTP port, for ssdiskdb URLs without one.
const defaultPort = "8971"

// The same rule as the Node.js client. Nothing is percent-decoded: a server ID
// may be an IPv6 address with a zone ("fe80::1%eth0").
var (
	uriPattern        = regexp.MustCompile(`^(ssdiskdb|ssdiskdb\+https)://([^@]+)@([^/]+)/([^?#]+)$`)
	grpcPattern       = regexp.MustCompile(`^ssdiskdb\+grpc(\+encry)?://`)
	encryptionPattern = regexp.MustCompile(`^ssdiskdb\+encry://|[?&]key=`)
	httpPattern       = regexp.MustCompile(`^https?://`)
	headerPattern     = regexp.MustCompile(`^[\x20-\x7e]+$`)
)

// target is where requests go and how they identify themselves.
type target struct {
	baseURL  string // http(s)://host:port, without a trailing slash
	apiKey   string
	serverID string
}

// parseURL reads a connection URL. apiKey and serverID, if not empty, replace
// those of the URL. Errors never repeat the URL, because it may hold the key.
func parseURL(raw, apiKey, serverID string) (target, error) {
	invalid := func(format string, args ...any) (target, error) {
		return target{}, fmt.Errorf("%w: %s", ErrInvalidConfig, fmt.Sprintf(format, args...))
	}
	if grpcPattern.MatchString(raw) {
		return invalid("ssdiskdb+grpc:// URLs are not supported: this client speaks HTTP; use %s with the server's HTTP port", urlFormat)
	}
	if encryptionPattern.MatchString(raw) {
		return invalid("client-side encryption was removed from SSDiskDB; use %s, and TLS for data in transit", urlFormat)
	}

	base := raw
	isURI := !httpPattern.MatchString(raw)
	if isURI {
		match := uriPattern.FindStringSubmatch(raw)
		if match == nil {
			return invalid("invalid connection URL; expected %s", urlFormat)
		}
		scheme := "http://"
		if match[1] == "ssdiskdb+https" {
			scheme = "https://"
		}
		base = scheme + match[3]
		if apiKey == "" {
			apiKey = match[2]
		}
		if serverID == "" {
			serverID = match[4]
		}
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

	parsed, err := url.Parse(base)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return invalid("invalid host in connection URL; expected %s", urlFormat)
	}
	if isURI && parsed.Port() == "" {
		base = strings.TrimSuffix(base, ":") + ":" + defaultPort
	}
	return target{baseURL: strings.TrimRight(base, "/"), apiKey: apiKey, serverID: serverID}, nil
}
