package server

import (
	"net/http"
	"strconv"
	"strings"
)

// auditEntry is one row of audit_log as the Audit page shows it (step 13.5).
type auditEntry struct {
	ID         int64  `json:"id"`
	At         string `json:"at"`
	Actor      string `json:"actor"`
	Role       string `json:"role"`
	Action     string `json:"action"`
	Target     string `json:"target"`
	Detail     string `json:"detail"`
	RemoteAddr string `json:"remoteAddr"`
}

// auditLog serves GET /api/audit: newest first, a page at a time.
// Query: limit (1–500, default 100), before (an id, for the next page),
// actor (exact) and action (prefix, such as "request." or "login").
func (a *authAPI) auditLog(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit := 100
	if text := q.Get("limit"); text != "" {
		n, err := strconv.Atoi(text)
		if err != nil || n < 1 || n > 500 {
			problem(w, 400, "limit must be a whole number from 1 to 500")
			return
		}
		limit = n
	}
	where, args := []string{"1=1"}, []any{}
	if text := q.Get("before"); text != "" {
		n, err := strconv.ParseInt(text, 10, 64)
		if err != nil || n < 1 {
			problem(w, 400, "before must be an entry id")
			return
		}
		where, args = append(where, "id<?"), append(args, n)
	}
	if actor := q.Get("actor"); actor != "" {
		where, args = append(where, "actor=?"), append(args, actor)
	}
	if action := q.Get("action"); action != "" {
		escaped := strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(action)
		where, args = append(where, `action LIKE ? ESCAPE '\'`), append(args, escaped+"%")
	}
	rows, err := a.store.DB().QueryContext(r.Context(),
		"SELECT id,at,actor,role,action,target,detail,remote_addr FROM audit_log WHERE "+strings.Join(where, " AND ")+" ORDER BY id DESC LIMIT ?",
		append(args, limit+1)...)
	if err != nil {
		unavailable(w)
		return
	}
	defer func() { _ = rows.Close() }()
	entries := []auditEntry{}
	for rows.Next() {
		var e auditEntry
		var at int64
		if err := rows.Scan(&e.ID, &at, &e.Actor, &e.Role, &e.Action, &e.Target, &e.Detail, &e.RemoteAddr); err != nil {
			unavailable(w)
			return
		}
		e.At = isoDate(at)
		entries = append(entries, e)
	}
	if rows.Err() != nil {
		unavailable(w)
		return
	}
	var next any
	if len(entries) > limit {
		entries = entries[:limit]
		next = entries[limit-1].ID
	}
	reply(w, 200, map[string]any{"entries": entries, "next": next})
}
