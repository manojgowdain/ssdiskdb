package service

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// The background service turns on the engine's listener for Redis clients
// (RESP2 and RESP3), as 0.5 did: 6379, or 6380 when 6379 is taken, with a
// random password. Both go into the engine's config file, which only the
// service account (and root) can read.

// redisConfig is the config file text for a new installation.
func redisConfig() (string, error) {
	port := 6379
	if !portFree(port) {
		port = 6380
	}
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		return "", err
	}
	return fmt.Sprintf(`# SSDiskDB engine configuration (the same keys as ssdiskdb-server start options).

# Redis clients (RESP2 and RESP3) connect here; 'ssdiskdb service url' prints the URL.
# Delete these two lines and restart the service to turn the Redis listener off.
resp_port = %d
resp_password = %q
`, port, base64.RawURLEncoding.EncodeToString(secret)), nil
}

func portFree(port int) bool {
	l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return false
	}
	_ = l.Close()
	return true
}

// redisSettings reads resp_port, resp_host and resp_password from a config
// file: plain "key = value" lines, which is how the service writes them.
func redisSettings(text string) (port int, host, password string) {
	host = "127.0.0.1"
	for _, line := range strings.Split(text, "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok || strings.HasPrefix(strings.TrimSpace(key), "#") {
			continue
		}
		value = strings.TrimSpace(value)
		if unquoted, err := strconv.Unquote(value); err == nil {
			value = unquoted
		} else if len(value) >= 2 && value[0] == '\'' && value[len(value)-1] == '\'' {
			value = value[1 : len(value)-1]
		}
		switch strings.TrimSpace(key) {
		case "resp_port":
			port, _ = strconv.Atoi(value)
		case "resp_host":
			host = value
		case "resp_password":
			password = value
		}
	}
	return port, host, password
}

// RedisURL is the address Redis clients use for the installed service:
// redis://default:<password>@127.0.0.1:<port>. It is empty when the service
// has no Redis listener, and a note when its config file cannot be read.
func RedisURL() string {
	path := engineConfigPath()
	if path == "" {
		return ""
	}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return ""
	}
	if err != nil {
		return fmt.Sprintf("see %s (readable by the service account and root)", path)
	}
	port, host, password := redisSettings(string(data))
	if port <= 0 {
		return ""
	}
	if host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	u := url.URL{Scheme: "redis", Host: net.JoinHostPort(host, strconv.Itoa(port))}
	if password != "" {
		u.User = url.UserPassword("default", password)
	}
	return u.String()
}
