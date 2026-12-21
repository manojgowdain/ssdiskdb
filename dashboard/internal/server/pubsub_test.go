package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPubSubValidationAndStreamLimit(t *testing.T) {
	a := &authAPI{}
	for _, body := range []string{
		"{",
		`{"channel":"c","message":null}`,
		`{"channel":"","message":"v"}`,
		`{"channel":"c","message":"v"} {}`,
		`{"channel":"` + strings.Repeat("😀", 129) + `","message":"v"}`,
		`{"channel":"c","message":"` + strings.Repeat("x", pubsubBodyLimit) + `"}`,
	} {
		w := httptest.NewRecorder()
		a.pubsubPublish(w, httptest.NewRequest("POST", "/api/pubsub/publish", strings.NewReader(body)))
		if w.Code != http.StatusBadRequest {
			t.Fatalf("invalid body accepted: %d", w.Code)
		}
	}
	w := httptest.NewRecorder()
	a.pubsubEvents(w, httptest.NewRequest("GET", "/api/pubsub/events?pattern="+strings.Repeat("x", 257), nil), identity{})
	if w.Code != http.StatusBadRequest || a.eventStreams.Load() != 0 {
		t.Fatal("invalid pattern consumed a stream slot")
	}
	a.eventStreams.Store(maxEventStreams)
	w = httptest.NewRecorder()
	a.pubsubEvents(w, httptest.NewRequest("GET", "/api/pubsub/events", nil), identity{})
	if w.Code != http.StatusTooManyRequests || w.Header().Get("Retry-After") != "10" ||
		a.eventStreams.Load() != maxEventStreams {
		t.Fatal("stream limit did not preserve existing slots")
	}
}

func TestRemoteSessionCannotAccessPubSub(t *testing.T) {
	a := &authAPI{
		now: time.Now,
		remotes: map[string]*remoteSession{
			tokenHash("remote-test-token"): {name: "test", expires: time.Now().Add(time.Hour)},
		},
	}
	for _, route := range []struct{ method, path string }{
		{"GET", "/api/pubsub/events"},
		{"GET", "/api/pubsub/channels"},
		{"POST", "/api/pubsub/publish"},
	} {
		r := httptest.NewRequest(route.method, route.path, nil)
		r.AddCookie(&http.Cookie{Name: "session", Value: "remote-test-token"})
		w := httptest.NewRecorder()
		a.dataRoute(w, r)
		if w.Code != http.StatusNotImplemented {
			t.Errorf("%s: got %d, want 501", route.path, w.Code)
		}
	}
}
