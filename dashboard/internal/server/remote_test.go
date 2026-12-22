package server

import (
	"context"
	"encoding/json"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/store"
	"io"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// Run with a disposable second engine holding a private key in a sibling namespace.
func TestRemoteEngine(t *testing.T) {
	uri := os.Getenv("SSDB_DASH_TEST_URI")
	if uri == "" {
		t.Skip("requires a disposable remote engine")
	}
	ctx := context.Background()
	st, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	_, err = st.DB().Exec("INSERT INTO admin_account VALUES(1,'operator','unused',0)")
	if err != nil {
		t.Fatal(err)
	}
	h, err := NewHandler(ctx, st, io.Discard)
	if err != nil {
		t.Fatal(err)
	}
	payload, _ := json.Marshal(map[string]string{"type": "remote", "connectionUri": uri})
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/login", strings.NewReader(string(payload))))
	if w.Code != 200 {
		t.Fatalf("login: %d %s", w.Code, w.Body)
	}
	c := w.Result().Cookies()[0]
	call := func(method, path, body string, status int) string {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.AddCookie(c)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	call("POST", "/api/keys", `{"type":"string","key":"mine","value":"visible"}`, 200)
	listed := call("GET", "/api/keys?page=1", "", 200)
	if !strings.Contains(listed, "mine") || strings.Contains(listed, "sibling-secret") {
		t.Fatal(listed)
	}
	if got := call("GET", "/api/overview", "", 200); !strings.Contains(got, `"total":1`) {
		t.Fatal(got)
	}
	if got := call("POST", "/api/operations", `{"method":"get","args":["mine"]}`, 200); !strings.Contains(got, "visible") {
		t.Fatal(got)
	}
	call("GET", "/api/storage", "", 501)
	call("POST", "/api/maintenance", "{}", 501)
	call("GET", "/api/pubsub/channels", "", 501)
	call("GET", "/api/pubsub/events", "", 501)
	call("POST", "/api/pubsub/publish", `{"channel":"c","message":"m"}`, 501)
	var count int
	if err := st.DB().QueryRow("SELECT count(*) FROM sessions").Scan(&count); err != nil || count != 0 {
		t.Fatal("remote session persisted")
	}
	call("POST", "/api/logout", "", 200)
	call("GET", "/api/keys", "", 401)
}
