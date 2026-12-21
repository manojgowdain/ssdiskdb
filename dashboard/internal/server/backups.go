package server

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"regexp"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine/pb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

var backupName = regexp.MustCompile("^[A-Za-z0-9][A-Za-z0-9._-]*[.]ssdbak$")

func backupError(w http.ResponseWriter, err error) {
	s := status.Convert(err)
	switch s.Code() {
	case codes.NotFound:
		problem(w, http.StatusNotFound, s.Message())
	case codes.InvalidArgument:
		problem(w, http.StatusBadRequest, s.Message())
	case codes.AlreadyExists, codes.Aborted, codes.FailedPrecondition:
		problem(w, http.StatusConflict, s.Message())
	case codes.PermissionDenied:
		problem(w, http.StatusForbidden, "Backup operation denied")
	default:
		problem(w, http.StatusBadGateway, "Engine backup operation failed")
	}
}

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
			backupError(w, err)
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
	if len(name) > 188 || !backupName.MatchString(name) {
		problem(w, 400, "Invalid backup filename")
		return
	}
	if r.Method == "GET" {
		place := r.URL.Query().Get("place")
		if place != "" && place != "local" && place != "remote" {
			problem(w, http.StatusBadRequest, "Invalid backup location")
			return
		}
		s, err := a.engine.DownloadBackup(ctx, &pb.BackupFileRequest{Name: name, Place: place})
		if err != nil {
			backupError(w, err)
			return
		}
		headersSent := false
		for {
			part, err := s.Recv()
			if err != nil && err != io.EOF {
				if !headersSent {
					backupError(w, err)
					return
				}
				panic(http.ErrAbortHandler)
			}
			if !headersSent {
				headersSent = true
				w.Header().Set("Content-Type", "application/octet-stream")
				w.Header().Set("Cache-Control", "no-store")
				w.Header().Set("X-Content-Type-Options", "nosniff")
				w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
				w.WriteHeader(http.StatusOK)
			}
			if err == io.EOF {
				return
			}
			if _, err = w.Write(part.Data); err != nil {
				return
			}
		}
	}
	stream, err := a.engine.UploadBackup(ctx)
	if err != nil {
		backupError(w, err)
		return
	}
	if err = stream.Send(&pb.UploadChunk{Name: name}); err != nil {
		if err == io.EOF {
			_, err = stream.CloseAndRecv()
		}
		backupError(w, err)
		return
	}
	buf := make([]byte, 64<<10)
	for {
		n, err := r.Body.Read(buf)
		if n > 0 {
			if e := stream.Send(&pb.UploadChunk{Data: append([]byte(nil), buf[:n]...)}); e != nil {
				if e == io.EOF {
					_, e = stream.CloseAndRecv()
				}
				backupError(w, e)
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
		backupError(w, err)
		return
	}
	reply(w, 200, map[string]any{"result": nil})
}
