package server

import (
	"encoding/json"
	sdk "github.com/manojgowdain/ssdiskdb-go"
	"net/http"
	"strconv"
	"strings"
)

var typeNames = map[string]string{"s": "string", "h": "hash", "z": "zset", "l": "list", "st": "set", "pf": "exact-set", "geo": "geospatial", "x": "stream", "json": "json", "rl": "ratelimit"}

type storageKey struct{ kind, name, field string }

func parseStorage(raw string) (storageKey, bool) {
	kind, name, ok := strings.Cut(raw, ":")
	var field string
	if kind == "h" || kind == "z" {
		name, field, ok = strings.Cut(name, ":")
		name = unescapeName(name)
	}
	return storageKey{kind, name, field}, ok && typeNames[kind] != ""
}
func unescapeName(name string) string {
	return strings.NewReplacer("%3A", ":", "%25", "%").Replace(name)
}

// namespaceMatches reports whether a key of server passes the namespace filter;
// an empty filter or "all" (as the 0.x API and the Keys page send it) keeps every key.
func namespaceMatches(filter, server string) bool {
	return filter == "" || strings.EqualFold(filter, "all") || server == filter
}

func listData(w http.ResponseWriter, r *http.Request, target dataTarget, ns string) {
	q := r.URL.Query()
	page, limit := 0, 100
	var err error
	if q.Has("page") {
		page, err = strconv.Atoi(q.Get("page"))
		if err != nil || page < 1 || int64(page) > 1<<40 {
			problem(w, 400, "Invalid page")
			return
		}
		limit = 50
	}
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 500 {
			problem(w, 400, "Invalid limit")
			return
		}
	}
	overview := r.URL.Path == "/api/overview"
	rows := []any{}
	types, namespaces := map[string]int{}, map[string]int{}
	seen := map[[3]string]bool{}
	total, records := 0, 0
	cursor := q.Get("cursor")
	batchSize := limit
	paged := len(q) > 0 && !overview && page == 0
	if !paged {
		batchSize = 500
	}
	for {
		batch, err := target.GetAllKeysPage(r.Context(), sdk.KeyPageOptions{Cursor: cursor, Limit: batchSize, Type: q.Get("type"), Search: q.Get("search")})
		if err != nil {
			sendData(w, nil, err)
			return
		}
		for _, entry := range batch.Entries {
			records++
			k, _ := parseStorage(entry.Key)
			name, server := k.name, ns
			if server == "" {
				server = "Local"
				if tail, ok := strings.CutPrefix(name, "client:"); ok {
					if owner, logical, ok := strings.Cut(tail, ":"); ok {
						server, name = unescapeName(owner), logical
					}
				}
			}
			if !namespaceMatches(q.Get("namespace"), server) {
				continue
			}
			typ := typeNames[k.kind]
			if overview {
				id := [3]string{typ, server, name}
				if !seen[id] {
					seen[id] = true
					types[typ]++
					namespaces[server]++
				}
				continue
			}
			total++
			if page > 0 && (total <= (page-1)*limit || len(rows) >= limit) {
				continue
			}
			key, parent, full := name, "", name
			if k.kind == "h" || k.kind == "z" {
				key, parent, full = k.field, name, name+":"+k.field
			}
			var expires any
			if !entry.ExpiresAt.IsZero() {
				expires = entry.ExpiresAt.UnixMilli()
			}
			rows = append(rows, map[string]any{"type": typ, "server": server, "name": parent, "key": key, "fullName": full, "rawKey": entry.Key, "value": entry.Value, "expiresAt": expires})
		}
		if batch.Cursor != "" && batch.Cursor == cursor {
			problem(w, 502, "Engine repeated key cursor")
			return
		}
		cursor = batch.Cursor
		if cursor == "" || paged || (overview && records >= 50000) || (page > 0 && total >= 10000 && total >= page*limit) {
			break
		}
	}
	if overview {
		reply(w, 200, map[string]any{"total": len(seen), "types": types, "namespaces": namespaces, "exact": cursor == ""})
		return
	}
	if page > 0 {
		reply(w, 200, map[string]any{"entries": rows, "cursor": nil, "page": page, "pageSize": limit, "total": total, "exact": cursor == ""})
		return
	}
	if paged {
		var next any
		if cursor != "" {
			next = cursor
		}
		reply(w, 200, map[string]any{"entries": rows, "cursor": next})
		return
	}
	reply(w, 200, rows)
}

func mutateKey(w http.ResponseWriter, r *http.Request, target dataTarget) {
	var p struct {
		Type, Name, Key string
		TTL             *int64
		Value, Score    any
	}
	if !readBody(w, r, &p) {
		return
	}
	if p.TTL != nil && *p.TTL <= 0 {
		problem(w, 400, "TTL must be positive")
		return
	}
	ctx := r.Context()
	var method string
	var args []any
	if r.URL.Path == "/api/keys/ttl" || r.Method == "DELETE" {
		k, ok := parseStorage(p.Key)
		if !ok {
			problem(w, 400, "Invalid storage key")
			return
		}
		if r.URL.Path == "/api/keys/ttl" {
			method = "persist"
			args = []any{k.name}
			if p.TTL != nil {
				method = "expire"
				args = append(args, *p.TTL)
			}
			result, err := target.Do(ctx, method, args...)
			if err != nil {
				sendData(w, nil, err)
				return
			}
			encoded, _ := json.Marshal(result)
			if method == "expire" && (string(encoded) == "false" || string(encoded) == "0") {
				problem(w, 404, "Key no longer exists")
				return
			}
			ttl, err := target.Do(ctx, "ttl", k.name)
			sendData(w, map[string]any{"ttl": ttl}, err)
			return
		}
		switch k.kind {
		case "h":
			method = "hdel"
			args = []any{k.name, k.field}
		case "z":
			method = "zrem"
			args = []any{k.name, k.field}
		default:
			typ := typeNames[k.kind]
			if k.kind == "pf" || k.kind == "geo" {
				typ = k.kind
			}
			method = "del"
			args = []any{k.name, map[string]string{"type": typ}}
		}
	} else {
		switch p.Type {
		case "string":
			method = "set"
			args = []any{p.Key, p.Value}
		case "hash":
			method = "hset"
			args = []any{p.Name, p.Key, p.Value}
		case "zset":
			method = "zset"
			args = []any{p.Name, p.Key, p.Score}
		case "list", "set":
			items, ok := p.Value.([]any)
			if !ok || len(items) == 0 {
				problem(w, 400, "Expected a nonempty list")
				return
			}
			method = "rpush"
			if p.Type == "set" {
				method = "sadd"
			}
			args = []any{p.Key, items}
		case "json":
			method = "jsonset"
			args = []any{p.Key, p.Value}
		default:
			problem(w, 400, "Unknown key type")
			return
		}
		if p.TTL != nil && (p.Type == "string" || p.Type == "hash" || p.Type == "zset") {
			args = append(args, map[string]int64{"ttl": *p.TTL})
		}
	}
	_, err := target.Do(ctx, method, args...)
	if err == nil && p.TTL != nil && (method == "rpush" || method == "sadd" || method == "jsonset") {
		_, err = target.Do(ctx, "expire", p.Key, *p.TTL)
	}
	if err != nil {
		sendData(w, nil, err)
		return
	}
	_, _ = w.Write([]byte("OK"))
}
