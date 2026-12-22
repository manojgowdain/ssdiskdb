package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
)

type identity struct {
	name, role string
	remote     *remoteSession
}

func (a *authAPI) identity(r *http.Request) (identity, error) {
	if s := a.remote(r); s != nil {
		return identity{s.name, "admin", s}, nil
	}
	cookie, err := r.Cookie("session")
	if err != nil {
		return identity{}, nil
	}
	var id identity
	err = a.store.DB().QueryRowContext(r.Context(), "SELECT username, role FROM sessions WHERE token_hash=? AND expires_at>?", tokenHash(cookie.Value), a.now().UnixMilli()).Scan(&id.name, &id.role)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return id, err
}

// Routes default to denied until their role policy is specified.
func permitted(role, method, path string) bool {
	if role != "admin" && role != "senior" && role != "junior" {
		return false
	}
	admin := role == "admin"
	writer := role != "junior"
	switch path {
	case "/api/overview", "/api/stats", "/api/ratelimits", "/api/pubsub/events", "/api/pubsub/channels":
		return method == "GET"
	case "/api/operations":
		return method == "GET" || method == "POST" // operation metadata further restricts POST
	case "/api/keys":
		return method == "GET" || writer && (method == "POST" || method == "DELETE")
	case "/api/keys/ttl", "/api/pubsub/publish":
		return writer && method == "POST"
	case "/api/storage":
		return writer && method == "GET"
	case "/api/servers":
		return writer && (method == "GET" || method == "POST" || method == "DELETE")
	case "/api/servers/toggle-block":
		return writer && method == "POST"
	case "/api/servers/reissue-key", "/api/servers/scopes", "/api/maintenance", "/api/flush":
		return admin && method == "POST"
	case "/api/audit":
		return admin && method == "GET"
	case "/api/subaccounts":
		return admin && (method == "GET" || method == "POST" || method == "DELETE")
	case "/api/backups", "/api/backups/file":
		return admin && (method == "GET" || method == "POST")
	case "/api/connection":
		return method == "GET" || admin && method == "PUT"
	case "/api/connection/tls":
		return admin && (method == "POST" || method == "DELETE")
	}
	return false
}

type auditDB interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func (a *authAPI) audit(db auditDB, r *http.Request, id identity, action string) error {
	_, err := db.ExecContext(r.Context(), "INSERT INTO audit_log(at,actor,role,action,target,remote_addr) VALUES(?,?,?,?,?,?)", a.now().UnixMilli(), id.name, id.role, action, r.URL.Path, r.RemoteAddr)
	return err
}

func (a *authAPI) dataRoute(w http.ResponseWriter, r *http.Request) {
	id, err := a.identity(r)
	if err != nil {
		unavailable(w)
		return
	}
	if id.role == "" {
		problem(w, 401, "Sign in required")
		return
	}
	if !permitted(id.role, r.Method, r.URL.Path) {
		problem(w, 403, "Insufficient role")
		return
	}
	// The audit log lives in the dashboard's own database, also when connected to a remote server.
	if r.URL.Path == "/api/audit" {
		a.auditLog(w, r)
		return
	}
	if id.remote != nil && !remoteRoute(r.URL.Path) {
		problem(w, 501, "Available only on the server that owns the database")
		return
	}
	// Persist the request before dispatch so an engine mutation always has an audit trail.
	if r.Method != "GET" {
		if err := a.audit(a.store.DB(), r, id, "request."+r.Method); err != nil {
			unavailable(w)
			return
		}
	}
	if id.remote != nil {
		serveData(w, r, id.remote.client, id.name, id.role)
		return
	}
	if r.URL.Path == "/api/subaccounts" {
		a.subaccounts(w, r, id)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/api/servers") && a.engine != nil {
		a.servers(w, r, id)
		return
	}
	a.localData(w, r, id)
}

// remoteRoute reports whether path is served for a remote (connected) server:
// keys, overview, stats and operations. Everything else needs the local database.
func remoteRoute(path string) bool {
	return strings.HasPrefix(path, "/api/keys") || path == "/api/overview" || path == "/api/stats" || path == "/api/operations"
}
