package store

import (
	"context"
	"strings"
	"testing"
)

func TestCorpusSignIn(t *testing.T) {
	ctx := context.Background()
	s, _, err := OpenOrImport(ctx, t.TempDir(), engineCopy(t))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	for _, role := range []string{"admin", "senior", "junior"} {
		name := "corpus-" + role
		if got, err := s.Authenticate(ctx, name, "wrong"); err != nil || got != "" {
			t.Fatalf("invalid credentials for %s: %q %v", name, got, err)
		}
		for range 2 {
			if got, err := s.Authenticate(ctx, name, name+"-pass"); err != nil || got != role {
				t.Fatalf("%s: %q %v", name, got, err)
			}
		}
	}
	var hash string
	if err := s.db.QueryRow("SELECT password_hash FROM subaccounts WHERE role='junior'").Scan(&hash); err != nil || !strings.HasPrefix(hash, "scrypt$16384$8$1$") {
		t.Fatal("legacy credential upgrade failed", err)
	}
}
