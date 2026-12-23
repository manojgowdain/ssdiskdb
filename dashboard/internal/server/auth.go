package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine"
	"io"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/store"
)

const sessionLife = 24 * time.Hour
const attemptWindow = 15 * time.Minute

type authAPI struct {
	previous     *sample
	engine       *engine.Client
	remotes      map[string]*remoteSession
	store        *store.Store
	setupToken   string
	now          func() time.Time
	mu           sync.Mutex
	attempts     map[string][]time.Time
	sweep        time.Time
	shutdown     context.Context
	eventStreams atomic.Int32
	// remoteTransport wraps the HTTP transport to a remote server (tracing); nil: none.
	remoteTransport func(http.RoundTripper) http.RoundTripper
}

func randomToken() string {
	var raw [32]byte
	rand.Read(raw[:])
	return hex.EncodeToString(raw[:])
}

func tokenHash(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// Options are the parts of the dashboard a caller can leave out.
type Options struct {
	// Engine is the admin client of the local engine.
	Engine *engine.Client
	// RemoteTransport wraps the HTTP transport to a remote server (tracing).
	RemoteTransport func(http.RoundTripper) http.RoundTripper
}

// NewHandler is NewHandlerWith and only an engine client, if any.
func NewHandler(ctx context.Context, st *store.Store, console io.Writer, clients ...*engine.Client) (http.Handler, error) {
	var options Options
	if len(clients) > 0 {
		options.Engine = clients[0]
	}
	return NewHandlerWith(ctx, st, console, options)
}

// NewHandlerWith returns the dashboard's routes. Without an admin account it
// prints the setup token to console.
func NewHandlerWith(ctx context.Context, st *store.Store, console io.Writer, options Options) (http.Handler, error) {
	a := &authAPI{engine: options.Engine, remoteTransport: options.RemoteTransport, remotes: make(map[string]*remoteSession), store: st, now: time.Now, attempts: make(map[string][]time.Time), shutdown: ctx}
	empty, err := a.needsSetup(ctx)
	if err != nil {
		return nil, err
	}
	if empty {
		a.setupToken = randomToken()
		if _, err := fmt.Fprintln(console, "Dashboard setup token:", a.setupToken); err != nil {
			return nil, err
		}
	}
	mux := Handler()
	mux.HandleFunc("POST /api/setup", a.signIn)
	mux.HandleFunc("POST /api/login", a.signIn)
	mux.HandleFunc("GET /api/session", a.session)
	mux.HandleFunc("POST /api/logout", a.logout)
	mux.HandleFunc("/api/", a.dataRoute)
	return mux, nil
}

func (a *authAPI) needsSetup(ctx context.Context) (bool, error) {
	var empty bool
	err := a.store.DB().QueryRowContext(ctx, "SELECT NOT EXISTS(SELECT 1 FROM admin_account)").Scan(&empty)
	return empty, err
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
func problem(w http.ResponseWriter, status int, msg string) {
	reply(w, status, map[string]string{"error": msg})
}
func unavailable(w http.ResponseWriter) { problem(w, 500, "Account store unavailable") }

func setCookie(w http.ResponseWriter, r *http.Request, token string, age int) {
	http.SetCookie(w, &http.Cookie{Name: "session", Value: token, Path: "/", MaxAge: age, HttpOnly: true, Secure: r.TLS != nil, SameSite: http.SameSiteStrictMode})
}

// Reserve an attempt before password verification so concurrent requests share the limit.
func (a *authAPI) reserve(peer string) (func(), bool) {
	now := a.now()
	cutoff := now.Add(-attemptWindow)
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.sweep.After(now) {
		for ip, times := range a.attempts {
			if !times[len(times)-1].After(cutoff) {
				delete(a.attempts, ip)
			}
		}
		a.sweep = now.Add(attemptWindow)
	}
	times := a.attempts[peer]
	for len(times) > 0 && !times[0].After(cutoff) {
		times = times[1:]
	}
	if len(times) >= 5 {
		return nil, false
	}
	a.attempts[peer] = append(times, now)
	return func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		times := a.attempts[peer]
		for i, t := range times {
			if t.Equal(now) {
				times = append(times[:i], times[i+1:]...)
				if len(times) == 0 {
					delete(a.attempts, peer)
				} else {
					a.attempts[peer] = times
				}
				break
			}
		}
	}, true
}

func (a *authAPI) signIn(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	setup := r.URL.Path == "/api/setup"
	if setup {
		empty, err := a.needsSetup(ctx)
		if err != nil {
			unavailable(w)
			return
		}
		if !empty {
			problem(w, 409, "An admin account already exists. Sign in instead.")
			return
		}
	}
	var body struct{ Token, Username, Password, Type, ConnectionURI string }
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64<<10))
	if err != nil || json.Unmarshal(raw, &body) != nil {
		problem(w, 400, "Invalid sign-in request")
		return
	}
	if !setup && body.Type != "" && body.Type != "local" && body.Type != "remote" {
		problem(w, 501, "Remote sign-in unavailable")
		return
	}
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		peer = r.RemoteAddr
	}
	refund, allowed := a.reserve(peer)
	if !allowed {
		problem(w, 429, "Too many attempts. Try again later.")
		return
	}
	if !setup && body.Type == "remote" {
		if a.remoteLogin(w, r, body.ConnectionURI) {
			refund()
		}
		return
	}
	role := "admin"
	var passwordHash string
	if setup {
		if a.setupToken == "" || subtle.ConstantTimeCompare([]byte(body.Token), []byte(a.setupToken)) != 1 {
			problem(w, 403, "Invalid or missing setup token")
			return
		}
		if err := store.ValidateUsername(body.Username); err != nil {
			problem(w, 400, err.Error())
			return
		}
		if err := store.ValidatePassword(body.Password); err != nil {
			problem(w, 400, err.Error())
			return
		}
		passwordHash, err = store.HashPassword(body.Password)
	} else {
		role, err = a.store.Authenticate(ctx, body.Username, body.Password)
		if err == nil && role == "" {
			problem(w, 401, "Invalid username or password")
			return
		}
	}
	if err != nil {
		refund()
		unavailable(w)
		return
	}
	refund()
	tx, err := a.store.DB().BeginTx(ctx, nil)
	if err != nil {
		unavailable(w)
		return
	}
	defer func() { _ = tx.Rollback() }()
	now := a.now()
	if setup {
		res, err := tx.ExecContext(ctx, "INSERT INTO admin_account(id,username,password_hash,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO NOTHING", body.Username, passwordHash, now.UnixMilli())
		if err != nil {
			unavailable(w)
			return
		}
		count, err := res.RowsAffected()
		if err != nil {
			unavailable(w)
			return
		}
		if count == 0 {
			problem(w, 409, "An admin account already exists. Sign in instead.")
			return
		}
	}
	token := randomToken()
	_, err = tx.ExecContext(ctx, "DELETE FROM sessions WHERE expires_at<=?", now.UnixMilli())
	if err == nil {
		_, err = tx.ExecContext(ctx, "INSERT INTO sessions(token_hash,username,role,created_at,expires_at) VALUES(?,?,?,?,?)", tokenHash(token), body.Username, role, now.UnixMilli(), now.Add(sessionLife).UnixMilli())
	}
	if err == nil {
		err = a.audit(tx, r, identity{name: body.Username, role: role}, r.URL.Path)
	}
	if err != nil || tx.Commit() != nil {
		unavailable(w)
		return
	}
	setCookie(w, r, token, int(sessionLife.Seconds()))
	reply(w, 200, map[string]string{"status": "ok", "username": body.Username, "role": role})
}

func (a *authAPI) session(w http.ResponseWriter, r *http.Request) {
	empty, err := a.needsSetup(r.Context())
	if err != nil {
		unavailable(w)
		return
	}
	if remote := a.remote(r); remote != nil {
		reply(w, 200, map[string]any{"setupRequired": false, "authenticated": true, "role": "admin", "username": remote.name, "connection": remote.label, "remote": true})
		return
	}
	body := map[string]any{"setupRequired": empty, "authenticated": false}
	if c, err := r.Cookie("session"); err == nil && !empty {
		var name, role string
		err = a.store.DB().QueryRowContext(r.Context(), "SELECT username,role FROM sessions WHERE token_hash=? AND expires_at>?", tokenHash(c.Value), a.now().UnixMilli()).Scan(&name, &role)
		if err == nil {
			body["authenticated"] = true
			body["username"] = name
			body["role"] = role
			body["remote"] = false
		} else if !errors.Is(err, sql.ErrNoRows) {
			unavailable(w)
			return
		}
	}
	reply(w, 200, body)
}

func (a *authAPI) logout(w http.ResponseWriter, r *http.Request) {
	id, err := a.identity(r)
	if err != nil {
		unavailable(w)
		return
	}
	if id.role != "" {
		if err := a.audit(a.store.DB(), r, id, "logout"); err != nil {
			unavailable(w)
			return
		}
	}
	if c, err := r.Cookie("session"); err == nil {
		a.mu.Lock()
		if s := a.remotes[tokenHash(c.Value)]; s != nil {
			_ = s.client.Close()
			delete(a.remotes, tokenHash(c.Value))
		}
		a.mu.Unlock()
		if _, err := a.store.DB().ExecContext(r.Context(), "DELETE FROM sessions WHERE token_hash=?", tokenHash(c.Value)); err != nil {
			unavailable(w)
			return
		}
	}
	setCookie(w, r, "", -1)
	reply(w, 200, map[string]string{"status": "ok"})
}
