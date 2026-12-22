package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/store"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

func isoDate(ms int64) string { return time.UnixMilli(ms).UTC().Format("2006-01-02T15:04:05.000Z") }
func serverError(w http.ResponseWriter, err error) {
	switch status.Code(err) {
	case codes.NotFound:
		problem(w, 404, "Server not found")
	case codes.InvalidArgument:
		problem(w, 400, "Invalid server settings")
	default:
		problem(w, 502, "Engine registry unavailable")
	}
}
func (a *authAPI) servers(w http.ResponseWriter, r *http.Request, id identity) {
	ctx := engine.WithActor(r.Context(), id.name)
	if r.Method == "GET" {
		servers, err := a.engine.ListServers(ctx, &pb.Empty{})
		if err != nil {
			serverError(w, err)
			return
		}
		activity, err := a.engine.ClientActivity(ctx, &pb.Empty{})
		if err != nil {
			serverError(w, err)
			return
		}
		seen := map[string]int64{}
		for _, c := range activity.Clients {
			seen[c.Identity] = c.LastSeenMs
		}
		rows := make([]map[string]any, 0, len(servers.Servers))
		for _, server := range servers.Servers {
			last, display, state := seen[server.Address], "Never", "Offline"
			if last > 0 {
				display = isoDate(last)
				if a.now().UnixMilli()-last < 30000 {
					state = "Online"
				}
			}
			blocked := server.Status == "blocked"
			if blocked {
				state = "Blocked"
			}
			key := "••••••••"
			if id.role == "admin" {
				key = server.ApiKey
			}
			// Scopes (step 13.2): null means full access.
			var scopes any
			if server.ScopesJson != "" {
				scopes = json.RawMessage(server.ScopesJson)
			}
			rows = append(rows, map[string]any{"address": server.Address, "apiKey": key, "blocked": blocked, "status": state, "lastHeartbeat": display, "scopes": scopes})
		}
		reply(w, 200, rows)
		return
	}
	var input struct {
		Address string
		APIKey  *string
		// Scopes: {"permissions":[...],"keys":[...]}; null for full access.
		Scopes json.RawMessage
	}
	if !readBody(w, r, &input) {
		return
	}
	if input.Address == "" {
		problem(w, 400, "Address is required")
		return
	}
	address := &pb.ServerAddress{Address: input.Address}
	var err error
	switch {
	case r.Method == "DELETE":
		var removed *pb.Removed
		removed, err = a.engine.RemoveServer(ctx, address)
		if err == nil && !removed.Removed {
			problem(w, 404, "Server not found")
			return
		}
	case r.URL.Path == "/api/servers/toggle-block":
		_, err = a.engine.ToggleServerBlocked(ctx, address)
	case r.URL.Path == "/api/servers/scopes":
		text := scopesText(input.Scopes)
		_, err = a.engine.UpsertServer(ctx, &pb.UpsertServerRequest{Address: input.Address, KeepKey: true, ScopesJson: &text})
	case r.URL.Path == "/api/servers/reissue-key":
		var server *pb.Server
		server, err = a.engine.ReissueServerKey(ctx, address)
		if err == nil {
			reply(w, 200, map[string]string{"apiKey": server.ApiKey})
			return
		}
	default:
		req := &pb.UpsertServerRequest{Address: input.Address}
		if input.Scopes != nil {
			text := scopesText(input.Scopes)
			req.ScopesJson = &text
		}
		if input.APIKey != nil {
			if len(utf16.Encode([]rune(*input.APIKey))) < 8 {
				problem(w, 400, "API key must be at least 8 characters")
				return
			}
			req.ApiKey = *input.APIKey
		}
		var server *pb.Server
		server, err = a.engine.UpsertServer(ctx, req)
		// The engine stores only a hash of the key (schema v2): this answer is
		// the only time the admin can see a generated key.
		if err == nil && id.role == "admin" && input.APIKey == nil && !strings.HasPrefix(server.ApiKey, "•") {
			reply(w, 200, map[string]string{"apiKey": server.ApiKey})
			return
		}
	}
	if err != nil {
		serverError(w, err)
		return
	}
	_, _ = w.Write([]byte("OK"))
}

// scopesText is the engine form of submitted scopes: "" (full access) for
// null or nothing; the engine checks the rest.
func scopesText(raw json.RawMessage) string {
	if text := strings.TrimSpace(string(raw)); text != "" && text != "null" {
		return text
	}
	return ""
}

func (a *authAPI) subaccounts(w http.ResponseWriter, r *http.Request, id identity) {
	ctx := r.Context()
	if r.Method == "GET" {
		rows, err := a.store.DB().QueryContext(ctx, "SELECT username,role,created_at FROM subaccounts ORDER BY username")
		if err != nil {
			unavailable(w)
			return
		}
		defer func() { _ = rows.Close() }()
		result := []map[string]string{}
		for rows.Next() {
			var user, role string
			var created int64
			if err := rows.Scan(&user, &role, &created); err != nil {
				unavailable(w)
				return
			}
			result = append(result, map[string]string{"username": user, "role": role, "createdAt": isoDate(created)})
		}
		if rows.Err() != nil {
			unavailable(w)
			return
		}
		reply(w, 200, result)
		return
	}
	var input struct{ Username, Password, Role, AdminPassword string }
	if !readBody(w, r, &input) {
		return
	}
	if input.Username == "" || input.AdminPassword == "" {
		problem(w, 400, "Username and adminPassword are required")
		return
	}
	role, err := a.store.Authenticate(ctx, id.name, input.AdminPassword)
	if err != nil {
		unavailable(w)
		return
	}
	if role != "admin" {
		problem(w, 401, "Invalid admin password")
		return
	}
	var hash string
	if r.Method == "POST" {
		if err := store.ValidateUsername(input.Username); err != nil {
			problem(w, 400, err.Error())
			return
		}
		if err := store.ValidatePassword(input.Password); err != nil {
			problem(w, 400, err.Error())
			return
		}
		if input.Username == id.name || (input.Role != "senior" && input.Role != "junior") {
			problem(w, 400, "Invalid subaccount username or role")
			return
		}
		hash, err = store.HashPassword(input.Password)
		if err != nil {
			unavailable(w)
			return
		}
	}
	tx, err := a.store.DB().BeginTx(ctx, nil)
	if err != nil {
		unavailable(w)
		return
	}
	defer func() { _ = tx.Rollback() }()
	if r.Method == "POST" {
		_, err = tx.ExecContext(ctx, "INSERT INTO subaccounts(username,password_hash,role,created_at) VALUES(?,?,?,?) ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,role=excluded.role", input.Username, hash, input.Role, a.now().UnixMilli())
	} else {
		res, e := tx.ExecContext(ctx, "DELETE FROM subaccounts WHERE username=?", input.Username)
		if e != nil {
			unavailable(w)
			return
		}
		count, e := res.RowsAffected()
		if e != nil {
			unavailable(w)
			return
		}
		if count == 0 {
			problem(w, 404, "Subaccount not found")
			return
		}
	}
	if err == nil {
		_, err = tx.ExecContext(ctx, "DELETE FROM sessions WHERE username=? AND role!='admin'", input.Username)
	}
	if err != nil || tx.Commit() != nil {
		unavailable(w)
		return
	}
	_, _ = w.Write([]byte("OK"))
}
