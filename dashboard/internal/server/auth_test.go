package server

import (
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/store"
)

func TestLocalSignInLifecycle(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	var out bytes.Buffer
	h, err := NewHandler(ctx, st, &out)
	if err != nil {
		t.Fatal(err)
	}
	fields := strings.Fields(out.String())
	if len(fields) != 4 || len(fields[3]) != 64 {
		t.Fatal("expected one setup token")
	}
	token := fields[3]
	call := func(method, path, body string, c *http.Cookie, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, "https://localhost"+path, strings.NewReader(body))
		if c != nil {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s got %d want %d: %s", path, w.Code, want, w.Body)
		}
		return w
	}
	session := func(c *http.Cookie, fragment string) {
		t.Helper()
		if !strings.Contains(call("GET", "/api/session", "", c, 200).Body.String(), fragment) {
			t.Fatal("missing session state", fragment)
		}
	}
	session(nil, `"setupRequired":true`)
	setup := fmt.Sprintf(`{"username":"operator","password":"password123","token":"%s"}`, token)
	call("POST", "/api/setup", "{}", nil, 403)
	call("POST", "/api/setup", strings.Replace(setup, "operator", "bad name", 1), nil, 400)
	c := call("POST", "/api/setup", setup, nil, 200).Result().Cookies()[0]
	if c.Name != "session" || c.MaxAge != 86400 || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode {
		t.Fatal("incorrect session cookie attributes")
	}
	call("POST", "/api/setup", setup, nil, 409)
	out.Reset()
	h, err = NewHandler(ctx, st, &out)
	if err != nil || out.Len() != 0 {
		t.Fatal("unexpected token on restart", err)
	}
	session(c, `"role":"admin"`)
	cleared := call("POST", "/api/logout", "", c, 200).Result().Cookies()[0]
	if cleared.MaxAge >= 0 {
		t.Fatal("logout did not clear cookie")
	}
	session(c, `"authenticated":false`)
	c = call("POST", "/api/login", setup, nil, 200).Result().Cookies()[0]
	session(c, `"username":"operator"`)
	if _, err := st.DB().Exec("UPDATE sessions SET expires_at=0 WHERE token_hash=?", tokenHash(c.Value)); err != nil {
		t.Fatal(err)
	}
	session(c, `"authenticated":false`)
	for range 5 {
		call("POST", "/api/login", "{}", nil, 401)
	}
	call("POST", "/api/login", setup, nil, 429)
}

func TestThrottleWindow(t *testing.T) {
	now := time.Now()
	a := authAPI{now: func() time.Time { return now }, attempts: map[string][]time.Time{}}
	for range 5 {
		if _, ok := a.reserve("a"); !ok {
			t.Fatal("early rejection")
		}
	}
	now = now.Add(attemptWindow - time.Second)
	if _, ok := a.reserve("a"); ok {
		t.Fatal("early reset")
	}
	if _, ok := a.reserve("b"); !ok {
		t.Fatal("second IP limited")
	}
	now = now.Add(time.Second)
	if _, ok := a.reserve("a"); !ok {
		t.Fatal("limit did not expire")
	}
}
