package server

import (
	"strings"
	"testing"
)

func TestRoleMatrix(t *testing.T) {
	groups := map[string]string{
		"admin senior junior": "GET/overview GET/stats GET/ratelimits GET/pubsub/events GET/pubsub/channels GET/operations POST/operations GET/keys GET/connection",
		"admin senior":        "POST/keys DELETE/keys POST/keys/ttl POST/pubsub/publish GET/storage GET/servers POST/servers DELETE/servers POST/servers/toggle-block",
		"admin":               "GET/audit POST/servers/reissue-key POST/servers/scopes POST/maintenance POST/flush GET/subaccounts POST/subaccounts DELETE/subaccounts GET/backups POST/backups GET/backups/file POST/backups/file PUT/connection POST/connection/tls DELETE/connection/tls",
	}
	for allowed, routes := range groups {
		for _, route := range strings.Fields(routes) {
			method, path, _ := strings.Cut(route, "/")
			for _, role := range []string{"guest", "junior", "senior", "admin"} {
				want := strings.Contains(allowed, role)
				if permitted(role, method, "/api/"+path) != want {
					t.Errorf("%s %s: want %v", role, route, want)
				}
			}
		}
	}
}
