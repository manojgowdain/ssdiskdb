package server

import (
	"encoding/json"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"net/http"
)

func (a *authAPI) storage(w http.ResponseWriter, r *http.Request, id identity) {
	ctx := r.Context()
	if r.URL.Path == "/api/ratelimits" {
		report, err := a.engine.RateLimitActivity(ctx, &pb.TopRequest{})
		if err != nil {
			serverError(w, err)
			return
		}
		reply(w, 200, json.RawMessage(report.Json))
		return
	}
	if r.URL.Path == "/api/maintenance" {
		var p struct {
			Action   string
			Repair   bool
			ReadOnly *bool
		}
		if !readBody(w, r, &p) {
			return
		}
		var result any
		var err error
		switch p.Action {
		case "check":
			var v *pb.JsonReport
			v, err = a.engine.CheckIntegrity(ctx, &pb.CheckIntegrityRequest{Repair: p.Repair})
			if err == nil {
				result = json.RawMessage(v.Json)
			}
		case "readonly":
			if p.ReadOnly == nil {
				problem(w, 400, "readOnly must be a boolean")
				return
			}
			_, err = a.engine.SetReadOnly(ctx, &pb.SetReadOnlyRequest{ReadOnly: *p.ReadOnly})
		case "clear-cache":
			var v *pb.Count
			v, err = a.engine.CacheInvalidate(ctx, &pb.CachePrefixRequest{})
			if err == nil {
				result = v.Count
			}
		case "compact":
			_, err = a.engine.Compact(ctx, &pb.Empty{})
		default:
			problem(w, 400, "Unknown maintenance action")
			return
		}
		if err != nil {
			serverError(w, err)
			return
		}
		reply(w, 200, map[string]any{"result": result})
		return
	}
	usage, err := a.engine.Usage(ctx, &pb.UsageRequest{OptionsJson: `{"maxRecords":50000,"top":10}`})
	if err != nil {
		serverError(w, err)
		return
	}
	health, err := a.engine.Health(ctx, &pb.Empty{})
	if err != nil {
		serverError(w, err)
		return
	}
	info, err := a.engine.Info(ctx, &pb.InfoRequest{})
	if err != nil {
		serverError(w, err)
		return
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(info.Json), &fields) != nil {
		problem(w, 502, "Invalid engine info")
		return
	}
	out := map[string]any{"usage": json.RawMessage(usage.Json), "health": json.RawMessage(health.Json)}
	for _, key := range []string{"disk", "durability", "readOnly", "uptimeMs", "cache"} {
		out[key] = fields[key]
	}
	var level map[string]any
	// Missing or bad LevelDB stats leave the fields empty.
	_ = json.Unmarshal(fields["leveldb"], &level)
	out["leveldb"] = map[string]any{"approximateMemoryUsage": level["approximateMemoryUsage"], "filesPerLevel": level["filesPerLevel"]}
	if id.role == "admin" {
		out["storagePath"] = fields["storagePath"]
		out["backups"] = fields["backups"]
	}
	reply(w, 200, out)
}
