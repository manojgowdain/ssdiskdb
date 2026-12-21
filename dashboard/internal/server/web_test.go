package server

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/manojgowdain/ssdiskdb/dashboard/web"
)

func TestEmbeddedWebUI(t *testing.T) {
	h := Handler()

	// / serves embedded index.html.
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Content-Type"), "text/html") || !strings.Contains(w.Body.String(), "id=\"root\"") {
		t.Fatalf("GET /: status=%d ct=%q body=%q", w.Code, w.Header().Get("Content-Type"), w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-cache" {
		t.Fatalf("GET /: unexpected Cache-Control %q", w.Header().Get("Cache-Control"))
	}

	// HEAD / returns 200 with empty body.
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("HEAD", "/", nil))
	if w.Code != http.StatusOK || w.Body.Len() != 0 {
		t.Fatalf("HEAD /: status=%d len=%d", w.Code, w.Body.Len())
	}

	// SPA route falls back to index.html.
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/connect", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "id=\"root\"") {
		t.Fatalf("GET /connect: status=%d", w.Code)
	}

	// Missing asset returns 404 (not index.html).
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/assets/does-not-exist.js", nil))
	if w.Code != http.StatusNotFound {
		t.Fatalf("GET missing asset: got %d, want 404", w.Code)
	}

	// /api/* never falls back to HTML.
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/api/unknown", nil))
	if w.Code != http.StatusNotFound || !strings.Contains(w.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("GET /api/unknown: status=%d ct=%q", w.Code, w.Header().Get("Content-Type"))
	}

	// /healthz still returns JSON.
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/healthz", nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), "ssdiskdb-dashboard") {
		t.Fatalf("GET /healthz: status=%d body=%s", w.Code, w.Body.String())
	}

	// Real embedded asset serves with immutable caching.
	assets, err := fs.ReadDir(web.Assets, "dist/assets")
	if err != nil || len(assets) == 0 {
		t.Fatalf("embedded dist/assets missing: %v", err)
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/assets/"+assets[0].Name(), nil))
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("GET /assets/%s: status=%d cc=%q", assets[0].Name(), w.Code, w.Header().Get("Cache-Control"))
	}
}
