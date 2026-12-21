package server

import (
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"

	"github.com/manojgowdain/ssdiskdb/dashboard/web"
)

func webHandler() http.HandlerFunc {
	dist, err := fs.Sub(web.Assets, "dist")
	if err != nil {
		return func(w http.ResponseWriter, _ *http.Request) {
			problem(w, http.StatusInternalServerError, "Embedded dashboard UI unavailable")
		}
	}
	indexHTML, _ := fs.ReadFile(dist, "index.html")
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				w.WriteHeader(http.StatusMethodNotAllowed)
				return
			}
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api" {
			problem(w, http.StatusNotFound, "Not Found")
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			problem(w, http.StatusMethodNotAllowed, "Method not allowed")
			return
		}
		cleaned := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
		if cleaned == "" {
			cleaned = "index.html"
		}
		if cleaned != "index.html" {
			if data, err := fs.ReadFile(dist, cleaned); err == nil {
				serveEmbeddedFile(w, r, cleaned, data)
				return
			}
			// Real asset paths with extensions should 404 rather than return index.html.
			if strings.HasPrefix(cleaned, "assets/") || path.Ext(cleaned) != "" {
				http.NotFound(w, r)
				return
			}
		}
		if len(indexHTML) == 0 {
			problem(w, http.StatusInternalServerError, "Embedded dashboard UI unavailable")
			return
		}
		serveEmbeddedFile(w, r, "index.html", indexHTML)
	}
}

func serveEmbeddedFile(w http.ResponseWriter, r *http.Request, name string, data []byte) {
	ext := strings.ToLower(path.Ext(name))
	contentType := mime.TypeByExtension(ext)
	switch ext {
	case ".html":
		contentType = "text/html; charset=utf-8"
	case ".js", ".mjs":
		contentType = "text/javascript; charset=utf-8"
	case ".css":
		contentType = "text/css; charset=utf-8"
	case ".svg":
		contentType = "image/svg+xml"
	case ".json":
		contentType = "application/json"
	case ".wasm":
		contentType = "application/wasm"
	}
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.HasPrefix(name, "assets/") {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}
