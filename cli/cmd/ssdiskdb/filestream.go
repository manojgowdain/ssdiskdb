package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// The backup-file commands send and receive file contents through the engine
// admin API (StreamFileOut, StreamFileIn), so this program reads and writes the
// file itself, as the calling user. The engine may run where this program's
// files are out of its reach: as a background service with a private /tmp and
// no access to home folders, or on another machine. Engines from before these
// calls answer Unimplemented, and the commands then pass the path instead.
// They also pass the path when the file or its folder does not exist here,
// so the engine answers from what it can see, as before.

// unimplemented reports an engine that does not have the streaming calls.
func unimplemented(err error) bool { return status.Code(err) == codes.Unimplemented }

// usePath: fall back to the path-based call.
func usePath(err error) bool { return unimplemented(err) || errors.Is(err, fs.ErrNotExist) }

// withPath returns the engine's report with "path" set to the file here.
func withPath(reportJSON, file string) (string, error) {
	r := map[string]any{}
	if err := json.Unmarshal([]byte(reportJSON), &r); err != nil {
		return "", fmt.Errorf("the engine sent an unreadable report: %w", err)
	}
	r["path"] = file
	out, err := json.Marshal(r)
	return string(out), err
}

// streamOut runs a backup or export in the engine and writes the result to
// file. The bytes go to a temporary file next to it that replaces file only
// when everything arrived, so a failure never leaves a partial file behind.
func streamOut(ctx context.Context, api filesAPI, operation, options, file string) (string, error) {
	stream, err := api.StreamFileOut(ctx, &pb.StreamFileRequest{Operation: operation, OptionsJson: options})
	if err != nil {
		return "", err
	}
	tmp, err := os.CreateTemp(filepath.Dir(file), "."+filepath.Base(file)+".part-*")
	if err != nil {
		return "", err
	}
	done := false
	defer func() {
		if !done {
			_ = tmp.Close()
			_ = os.Remove(tmp.Name())
		}
	}()
	report := ""
	for {
		chunk, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", err
		}
		if _, err := tmp.Write(chunk.GetData()); err != nil {
			return "", err
		}
		if chunk.GetReportJson() != "" {
			report = chunk.GetReportJson()
		}
	}
	if report == "" {
		return "", errors.New("the engine stopped before the end of the file; nothing was written")
	}
	if err := tmp.Sync(); err != nil {
		return "", err
	}
	if err := tmp.Close(); err != nil {
		return "", err
	}
	if err := os.Rename(tmp.Name(), file); err != nil {
		return "", err
	}
	done = true
	return withPath(report, file)
}

// streamIn sends file to the engine for a restore, verify or import.
func streamIn(ctx context.Context, api filesAPI, operation, options string, confirmed bool, file string) (string, error) {
	in, err := os.Open(file)
	if err != nil {
		return "", err
	}
	defer func() { _ = in.Close() }()
	stream, err := api.StreamFileIn(ctx)
	if err != nil {
		return "", err
	}
	first := true
	buffer := make([]byte, 64<<10)
	for {
		n, readErr := in.Read(buffer)
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			_ = stream.CloseSend()
			return "", readErr
		}
		if n > 0 || first {
			msg := &pb.StreamFileUpload{Data: append([]byte(nil), buffer[:n]...)}
			if first {
				msg.Operation, msg.OptionsJson, msg.Confirmed = operation, options, confirmed
				first = false
			}
			if err := stream.Send(msg); err != nil {
				// io.EOF: the engine ended the call; CloseAndRecv has its reason.
				if !errors.Is(err, io.EOF) {
					return "", err
				}
				break
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
	}
	res, err := stream.CloseAndRecv()
	if err != nil {
		return "", err
	}
	return withPath(res.GetJson(), file)
}
