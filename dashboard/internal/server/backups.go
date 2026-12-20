package server

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"regexp"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
)

var backupName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._-]*[.]ssdbak$")

func (a *authAPI) backups(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if r.URL.Path == "/api/backups" {
		action, input := "list", map[string]any{}
		if r.Method == "POST" {
			if !readBody(w, r, &input) {
				return
			}
			action, _ = input["action"].(string)
			delete(input, "action")
		}
		raw, err := json.Marshal(input)
		if err != nil {
			problem(w, 400, "Invalid backup action")
			return
		}
		report, err := a.engine.ManageBackups(ctx, &pb.ManageBackupsRequest{Action: action, InputJson: string(raw), Confirmed: action == "restore"})
		if err != nil {
			serverError(w, err)
			return
		}
		result := json.RawMessage(report.Json)
		if r.Method == "GET" {
			reply(w, 200, result)
		} else {
			reply(w, 200, map[string]any{"result": result})
		}
		return
	}
	name := r.URL.Query().Get("name")
	if !backupName.MatchString(name) {
		problem(w, 400, "Invalid backup filename")
		return
	}
	if r.Method == "GET" {
		if r.URL.Query().Get("place") == "remote" {
			input, _ := json.Marshal(map[string]string{"name": name})
			if _, err := a.engine.ManageBackups(ctx, &pb.ManageBackupsRequest{Action: "fetch", InputJson: string(input)}); err != nil {
				serverError(w, err)
				return
			}
		}
		s, err := a.engine.DownloadBackup(ctx, &pb.BackupFileRequest{Name: name})
		if err != nil {
			serverError(w, err)
			return
		}
		first := true
		for {
			part, err := s.Recv()
			if err == io.EOF {
				return
			}
			if err != nil {
				if first {
					serverError(w, err)
					return
				}
				panic(http.ErrAbortHandler)
			}
			if first {
				first = false
				w.Header().Set("Content-Type", "application/octet-stream")
				w.Header().Set("Cache-Control", "no-store")
				w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
			}
			if _, err = w.Write(part.Data); err != nil {
				return
			}
		}
	}
	stream, err := a.engine.UploadBackup(ctx)
	if err != nil {
		serverError(w, err)
		return
	}
	if err = stream.Send(&pb.UploadChunk{Name: name}); err != nil {
		serverError(w, err)
		return
	}
	buf := make([]byte, 64<<10)
	for {
		n, err := r.Body.Read(buf)
		if n > 0 {
			if e := stream.Send(&pb.UploadChunk{Data: append([]byte(nil), buf[:n]...)}); e != nil {
				serverError(w, e)
				return
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			problem(w, 400, "Incomplete upload")
			return
		}
	}
	if _, err = stream.CloseAndRecv(); err != nil {
		serverError(w, err)
		return
	}
	reply(w, 200, map[string]any{"result": nil})
}
