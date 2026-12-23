package server

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	sdk "github.com/manojgowdain/ssdiskdb-go"
	"net/http"
	"net/url"
	"strings"
	"time"
)

//go:embed operations.json
var catalog json.RawMessage

type remoteSession struct {
	client      *sdk.Client
	name, label string
	expires     time.Time
}

func (a *authAPI) remoteLogin(w http.ResponseWriter, r *http.Request, uri string) bool {
	empty, err := a.needsSetup(r.Context())
	if err != nil {
		unavailable(w)
		return false
	}
	if empty {
		problem(w, 403, "Complete dashboard setup first")
		return false
	}
	u, err := url.Parse(uri)
	if err != nil || (u.Scheme != "ssdiskdb" && u.Scheme != "ssdiskdb+https") || u.User == nil || u.Host == "" {
		problem(w, 400, "Expected an SSDiskDB HTTP or HTTPS connection URI")
		return false
	}
	// The dashboard signs in through the HTTP API; the SDK would use gRPC by default.
	transport := sdk.HTTP
	if u.Scheme == "ssdiskdb+https" {
		transport = sdk.HTTPS
	}
	var remote http.RoundTripper = http.DefaultTransport.(*http.Transport).Clone()
	if a.remoteTransport != nil {
		remote = a.remoteTransport(remote)
	}
	client, err := sdk.Connect(r.Context(), uri, sdk.WithTransport(transport), sdk.WithHTTPClient(&http.Client{Transport: remote, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}), sdk.WithTimeout(10*time.Second))
	if err != nil {
		problem(w, 401, "Remote handshake failed")
		return false
	}
	if err := a.audit(a.store.DB(), r, identity{name: strings.TrimPrefix(u.Path, "/"), role: "admin"}, "remote.login"); err != nil {
		_ = client.Close()
		unavailable(w)
		return false
	}
	token := randomToken()
	name := strings.TrimPrefix(u.Path, "/")
	a.mu.Lock()
	for k, v := range a.remotes {
		if !v.expires.After(a.now()) {
			_ = v.client.Close()
			delete(a.remotes, k)
		}
	}
	a.remotes[tokenHash(token)] = &remoteSession{client, name, name + " @ " + u.Host, a.now().Add(sessionLife)}
	a.mu.Unlock()
	setCookie(w, r, token, int(sessionLife.Seconds()))
	reply(w, 200, map[string]string{"status": "ok", "role": "admin", "username": name})
	return true
}

func (a *authAPI) remote(r *http.Request) *remoteSession {
	c, err := r.Cookie("session")
	if err != nil {
		return nil
	}
	k := tokenHash(c.Value)
	a.mu.Lock()
	defer a.mu.Unlock()
	s := a.remotes[k]
	if s != nil && !s.expires.After(a.now()) {
		_ = s.client.Close()
		delete(a.remotes, k)
		return nil
	}
	return s
}

type dataTarget interface {
	Do(context.Context, string, ...any) (any, error)
	GetAllKeysPage(context.Context, sdk.KeyPageOptions) (sdk.KeyPage, error)
}

func serveData(w http.ResponseWriter, r *http.Request, target dataTarget, namespace, role string) {
	switch r.Method + " " + r.URL.Path {
	case "GET /api/keys", "GET /api/overview":
		listData(w, r, target, namespace)
	case "GET /api/operations":
		reply(w, 200, catalog)
	case "GET /api/stats":
		value, err := target.Do(r.Context(), "stats")
		sendData(w, value, err)
	case "POST /api/operations":
		var body struct {
			Method    string
			Args      []any
			Confirmed bool
			Wire      int
		}
		if !readBody(w, r, &body) {
			return
		}
		var ops []struct {
			Name                                      string
			RequiresConfirmation, ReadOnly, AdminOnly bool
		}
		if err := json.Unmarshal(catalog, &ops); err != nil {
			unavailable(w)
			return
		}
		for _, op := range ops {
			if op.Name != body.Method {
				continue
			}
			if (role == "junior" && !op.ReadOnly) || (role != "admin" && op.AdminOnly) {
				problem(w, 403, "Insufficient role")
				return
			}
			if op.RequiresConfirmation && !body.Confirmed {
				problem(w, 400, "Confirmation required")
				return
			}
			var value any
			var err error
			if remote, ok := target.(*sdk.Client); ok && body.Wire == 2 {
				value, err = remote.DoWire(r.Context(), op.Name, body.Args)
			} else {
				value, err = target.Do(r.Context(), op.Name, body.Args...)
			}
			sendData(w, map[string]any{"result": value}, err)
			return
		}
		problem(w, 400, "Unknown operation")
	case "POST /api/keys", "DELETE /api/keys", "POST /api/keys/ttl":
		mutateKey(w, r, target)
	case "GET /api/storage", "POST /api/maintenance", "GET /api/ratelimits":
		problem(w, 501, "Available only on the server that owns the database")
	default:
		problem(w, 404, "Unknown dashboard route")
	}
}

func readBody(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(v); err != nil {
		problem(w, 400, "Invalid JSON")
		return false
	}
	return true
}
func sendData(w http.ResponseWriter, v any, err error) {
	if err != nil {
		problem(w, 400, fmt.Sprintf("Operation failed: %v", err))
		return
	}
	reply(w, 200, v)
}
