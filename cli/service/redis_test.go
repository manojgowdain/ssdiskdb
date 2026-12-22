package service

import (
	"strings"
	"testing"
)

func TestRedisConfigRoundTrip(t *testing.T) {
	text, err := redisConfig()
	if err != nil {
		t.Fatal(err)
	}
	port, host, password := redisSettings(text)
	if (port != 6379 && port != 6380) || host != "127.0.0.1" || len(password) != 32 {
		t.Fatalf("port %d, host %q, password %d characters\n%s", port, host, len(password), text)
	}
	again, _ := redisConfig()
	if _, _, other := redisSettings(again); other == password {
		t.Fatal("two installations got the same password")
	}
}

func TestRedisSettingsReadsEditedFiles(t *testing.T) {
	port, host, password := redisSettings(strings.Join([]string{
		"# resp_port = 1",
		`resp_port=6390`,
		`  resp_host = '10.0.0.2'`,
		`resp_password = "p\"w"`,
		`port = 8971`,
	}, "\r\n"))
	if port != 6390 || host != "10.0.0.2" || password != `p"w` {
		t.Fatalf("got %d %q %q", port, host, password)
	}
	if port, _, _ := redisSettings("# no listener\n"); port != 0 {
		t.Fatalf("port = %d", port)
	}
}
