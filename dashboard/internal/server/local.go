package server

import (
	"context"
	"encoding/json"
	sdk "github.com/manojgowdain/ssdiskdb-go"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"net/http"
	"time"
)

type localTarget struct {
	client          *engine.Client
	role, namespace string
}

func (t localTarget) GetAllKeysPage(ctx context.Context, opt sdk.KeyPageOptions) (sdk.KeyPage, error) {
	res, err := t.client.KeysPage(ctx, &pb.KeysPageRequest{Cursor: opt.Cursor, Limit: uint32(opt.Limit), Search: opt.Search, Type: opt.Type, Namespace: t.namespace})
	var page sdk.KeyPage
	if err != nil {
		return page, err
	}
	page.Cursor = res.Cursor
	for _, e := range res.Entries {
		entry := sdk.KeyEntry{Key: e.Key, Value: json.RawMessage(e.ValueJson)}
		if e.HasExpiry {
			entry.ExpiresAt = time.UnixMilli(e.ExpiresAtMs)
		}
		page.Entries = append(page.Entries, entry)
	}
	return page, nil
}
func (t localTarget) Do(ctx context.Context, method string, args ...any) (any, error) {
	if args == nil {
		args = []any{}
	}
	encoded, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	res, err := t.client.CallUnscoped(ctx, &pb.CallUnscopedRequest{Method: method, ArgsJson: string(encoded), ReadOnly: t.role == "junior", Confirmed: true})
	if err != nil {
		return nil, err
	}
	return json.RawMessage(res.ResultJson), nil
}
func (a *authAPI) localData(w http.ResponseWriter, r *http.Request, id identity) {
	if a.engine == nil {
		problem(w, 503, "Engine unavailable")
		return
	}
	ctx := engine.WithActor(r.Context(), id.name)
	t := localTarget{a.engine, id.role, r.URL.Query().Get("namespace")}
	switch r.Method + " " + r.URL.Path {
	case "GET /api/storage", "POST /api/maintenance", "GET /api/ratelimits":
		a.storage(w, r.WithContext(ctx), id)
	case "GET /api/backups", "POST /api/backups", "GET /api/backups/file", "POST /api/backups/file":
		a.backups(w, r.WithContext(ctx))
	case "GET /api/pubsub/events", "GET /api/pubsub/channels", "POST /api/pubsub/publish":
		a.pubsub(w, r.WithContext(ctx), id)
	case "GET /api/connection", "PUT /api/connection", "POST /api/connection/tls", "DELETE /api/connection/tls":
		a.connection(w, r.WithContext(ctx), id)
	case "GET /api/stats":
		report, err := a.engine.Stats(ctx, &pb.Empty{})
		if err != nil {
			problem(w, 502, "Engine stats unavailable")
			return
		}
		var raw map[string]any
		if json.Unmarshal([]byte(report.Json), &raw) != nil {
			problem(w, 502, "Invalid engine stats")
			return
		}
		var snap sample
		if json.Unmarshal([]byte(report.Json), &snap) == nil {
			a.mu.Lock()
			raw["interval"] = interval(a.previous, snap)
			if a.previous == nil || snap.Performance.At >= a.previous.Performance.At || snap.Performance.Process.ID != a.previous.Performance.Process.ID {
				a.previous = &snap
			}
			a.mu.Unlock()
		}
		reply(w, 200, raw)
	case "GET /api/operations":
		res, err := a.engine.Catalog(ctx, &pb.Empty{})
		if err != nil {
			problem(w, 502, "Engine catalog unavailable")
			return
		}
		ops := []any{}
		for _, op := range res.Operations {
			if op.DashboardVisible && !op.Maintenance {
				var args []any
				// Bad example JSON falls back to no arguments below.
				_ = json.Unmarshal([]byte(op.ExampleArgsJson), &args)
				if args == nil {
					args = []any{}
				}
				ops = append(ops, map[string]any{"name": op.Name, "category": op.Category, "readOnly": op.ReadOnly, "adminOnly": op.AdminOnly, "requiresConfirmation": op.RequiresConfirmation, "exampleArgs": args})
			}
		}
		reply(w, 200, ops)
	case "POST /api/flush":
		_, err := a.engine.Flush(ctx, &pb.ConfirmRequest{Confirmed: true})
		if err != nil {
			sendData(w, nil, err)
			return
		}
		_, _ = w.Write([]byte("OK"))
	case "GET /api/keys", "POST /api/keys", "DELETE /api/keys", "POST /api/keys/ttl", "GET /api/overview", "POST /api/operations":
		serveData(w, r.WithContext(ctx), t, "", id.role)
	default:
		problem(w, 501, "Local engine route unavailable")
	}
}
