package server

import "testing"

func TestNamespaceFilter(t *testing.T) {
	for _, c := range []struct {
		filter, server string
		want           bool
	}{
		{"", "e2e-test", true},
		{"all", "e2e-test", true},
		{"All", "Local", true},
		{"e2e-test", "e2e-test", true},
		{"e2e-test", "e2e-other", false},
		{"Local", "e2e-test", false},
	} {
		if got := namespaceMatches(c.filter, c.server); got != c.want {
			t.Errorf("namespaceMatches(%q, %q) = %v", c.filter, c.server, got)
		}
	}
}
