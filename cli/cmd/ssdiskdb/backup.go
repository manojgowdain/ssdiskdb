package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// filesAPI is the part of the engine admin API the backup-file commands use.
type filesAPI interface {
	BackupToFile(ctx context.Context, in *pb.FileOperationRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	RestoreFromFile(ctx context.Context, in *pb.FileOperationRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	VerifyBackupFile(ctx context.Context, in *pb.FileOperationRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	ExportData(ctx context.Context, in *pb.FileOperationRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	ImportData(ctx context.Context, in *pb.FileOperationRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	KeysPage(ctx context.Context, in *pb.KeysPageRequest, opts ...grpc.CallOption) (*pb.KeysPageResponse, error)
	StreamFileOut(ctx context.Context, in *pb.StreamFileRequest, opts ...grpc.CallOption) (grpc.ServerStreamingClient[pb.StreamFileChunk], error)
	StreamFileIn(ctx context.Context, opts ...grpc.CallOption) (grpc.ClientStreamingClient[pb.StreamFileUpload, pb.JsonReport], error)
}

// openFiles connects to the engine; tests replace it.
var openFiles = func(t engine.Target) (filesAPI, func() error, error) {
	c, err := engine.Open(t)
	if err != nil {
		return nil, nil, err
	}
	return c, c.Close, nil
}

// callFiles runs fn with an engine connection. It returns the raw error, so
// that restore can tell an engine that is not running from other failures.
func callFiles(t engine.Target, fn func(ctx context.Context, api filesAPI) error) error {
	api, closeFn, err := openFiles(t)
	if err != nil {
		return err
	}
	defer func() { _ = closeFn() }()
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Hour)
	defer cancel()
	return fn(ctx, api)
}

// engineDown: the admin token does not exist yet, or nothing listens on the admin port.
func engineDown(err error) bool {
	return errors.Is(err, fs.ErrNotExist) || status.Code(err) == codes.Unavailable
}

func userError(err error) error {
	var exit exitCode
	if err == nil || errors.As(err, &exit) {
		return err
	}
	return engine.Message(err)
}

// backupPassphrase reads --passphrase-file, else SSDISKDB_BACKUP_PASSPHRASE.
func backupPassphrase(cmd *cobra.Command, required bool) (string, error) {
	if file, _ := cmd.Flags().GetString("passphrase-file"); file != "" {
		raw, err := os.ReadFile(file)
		if err != nil {
			return "", err
		}
		return strings.TrimSuffix(strings.TrimSuffix(string(raw), "\n"), "\r"), nil
	}
	if env := os.Getenv("SSDISKDB_BACKUP_PASSPHRASE"); env != "" {
		return env, nil
	}
	if required {
		return "", errors.New("--encrypt needs a passphrase: set SSDISKDB_BACKUP_PASSPHRASE or pass --passphrase-file <file>")
	}
	return "", nil
}

func optionsJSON(options map[string]any) string {
	raw, _ := json.Marshal(options)
	return string(raw)
}

// fileArg is the one file argument, made absolute: the engine reads and writes
// it on this machine but from its own working folder.
func fileArg(command, label string, args []string) (string, error) {
	if len(args) != 1 {
		return "", fmt.Errorf("Usage: ssdiskdb %s <%s> [--path <db-folder>]", command, label)
	}
	return filepath.Abs(args[0])
}

// report decodes a JSON report into fields for the text output.
type report map[string]any

func (r report) text(key string) string {
	switch v := r[key].(type) {
	case nil:
		return ""
	case string:
		return v
	case float64:
		return fmt.Sprintf("%.0f", v)
	default:
		return fmt.Sprint(v)
	}
}

func (r report) flag(key string) bool { b, _ := r[key].(bool); return b }

func decode(raw string) report {
	var r report
	_ = json.Unmarshal([]byte(raw), &r)
	if r == nil {
		r = report{}
	}
	return r
}

func backupCommands() []*cobra.Command {
	var commands []*cobra.Command
	add := func(use, short string, run func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error) *cobra.Command {
		var t engine.Target
		var asJSON bool
		cmd := &cobra.Command{Use: use, Short: short, Args: cobra.ArbitraryArgs, RunE: func(cmd *cobra.Command, args []string) error {
			return userError(run(cmd, args, t, asJSON))
		}}
		engineFlags(cmd, &t)
		cmd.Flags().BoolVar(&asJSON, "json", false, "print JSON")
		commands = append(commands, cmd)
		return cmd
	}
	passphraseFlag := func(cmd *cobra.Command) {
		cmd.Flags().String("passphrase-file", "", "file holding the backup passphrase (or SSDISKDB_BACKUP_PASSPHRASE)")
	}
	show := func(w io.Writer, asJSON bool, raw, text string) error {
		if asJSON {
			return printResult(w, raw)
		}
		_, err := fmt.Fprintln(w, text)
		return err
	}

	backup := add("backup <backup-file>", "Write a backup file", func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		file, err := fileArg("backup", "backup-file", args)
		if err != nil {
			return err
		}
		encrypt, _ := cmd.Flags().GetBool("encrypt")
		noCompress, _ := cmd.Flags().GetBool("no-compress")
		options := map[string]any{"compress": !noCompress}
		if encrypt {
			pass, err := backupPassphrase(cmd, true)
			if err != nil {
				return err
			}
			options["passphrase"] = pass
		}
		return callFiles(t, func(ctx context.Context, api filesAPI) error {
			raw, err := streamOut(ctx, api, "backup", optionsJSON(options), file)
			if usePath(err) {
				var res *pb.JsonReport
				if res, err = api.BackupToFile(ctx, &pb.FileOperationRequest{Path: file, OptionsJson: optionsJSON(options)}); err == nil {
					raw, err = res.GetJson(), engineWroteVisibly(file)
				}
			}
			if err != nil {
				return err
			}
			r := decode(raw)
			extra := ""
			if r.flag("encrypted") {
				extra += ", encrypted"
			}
			if r.flag("compressed") {
				extra += ", gzip"
			}
			return show(cmd.OutOrStdout(), asJSON, raw, fmt.Sprintf("Backup written: %s (%s records, %s bytes%s)", r.text("path"), r.text("records"), r.text("bytes"), extra))
		})
	})
	backup.Flags().Bool("encrypt", false, "encrypt with the backup passphrase")
	backup.Flags().Bool("no-compress", false, "do not gzip the backup")
	passphraseFlag(backup)

	restore := add("restore <backup-file>", "Restore a backup file (replaces data)", func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		file, err := fileArg("restore", "backup-file", args)
		if err != nil {
			return err
		}
		if yes, _ := cmd.Flags().GetBool("yes"); !yes {
			return errors.New("restore replaces data; add --yes to confirm (or --merge --yes to keep keys that are not in the backup)")
		}
		mode := "replace"
		if merge, _ := cmd.Flags().GetBool("merge"); merge {
			mode = "merge"
		}
		pass, err := backupPassphrase(cmd, false)
		if err != nil {
			return err
		}
		options := map[string]any{"mode": mode}
		if pass != "" {
			options["passphrase"] = pass
		}
		sentence := func(r report, path string) string {
			return fmt.Sprintf("Restored %s records from %s (%s; %s already expired)", r.text("restored"), path, r.text("mode"), r.text("skippedExpired"))
		}
		err = callFiles(t, func(ctx context.Context, api filesAPI) error {
			raw, err := streamIn(ctx, api, "restore", optionsJSON(options), true, file)
			if usePath(err) {
				var res *pb.JsonReport
				if res, err = api.RestoreFromFile(ctx, &pb.FileOperationRequest{Path: file, OptionsJson: optionsJSON(options), Confirmed: true}); err == nil {
					raw = res.GetJson()
				}
			}
			if err != nil {
				return err
			}
			r := decode(raw)
			return show(cmd.OutOrStdout(), asJSON, raw, sentence(r, r.text("path"))+".")
		})
		if err == nil || !engineDown(err) || t.DataDir == "" {
			return err
		}
		// The engine is not running: restore into the stopped folder with ssdiskdb-server.
		server, _ := cmd.Flags().GetString("server")
		exe, lookErr := serverExecutable(server)
		if lookErr != nil {
			return lookErr
		}
		var stdout, stderr bytes.Buffer
		offline := exec.Command(exe, "restore", "--path", t.DataDir, file, "--mode", mode)
		offline.Stdout, offline.Stderr = &stdout, &stderr
		offline.Env = os.Environ()
		if pass != "" {
			offline.Env = append(offline.Env, "SSDISKDB_BACKUP_PASSPHRASE="+pass)
		}
		if runErr := offline.Run(); runErr != nil {
			detail := strings.TrimSpace(stderr.String())
			if detail == "" {
				detail = runErr.Error()
			}
			return fmt.Errorf("offline restore failed: %s", detail)
		}
		raw := strings.TrimSpace(stdout.String())
		if lines := strings.Split(raw, "\n"); len(lines) > 0 {
			raw = strings.TrimSpace(lines[len(lines)-1])
		}
		r := decode(raw)
		if _, ok := r["restored"]; !ok {
			return show(cmd.OutOrStdout(), asJSON, `{"restored":null,"offline":true}`, fmt.Sprintf("Restore finished for %s (engine stopped: restored offline).", file))
		}
		r["path"], r["offline"] = file, true
		rawOut, _ := json.Marshal(r)
		return show(cmd.OutOrStdout(), asJSON, string(rawOut), sentence(r, file)+" (engine stopped: restored offline).")
	})
	restore.Flags().Bool("yes", false, "confirm that data is replaced")
	restore.Flags().Bool("merge", false, "keep keys that are not in the backup")
	restore.Flags().String("server", "", "ssdiskdb-server executable for an offline restore")
	passphraseFlag(restore)

	verify := add("verify <backup-file>", "Check a backup file", func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		file, err := fileArg("verify", "backup-file", args)
		if err != nil {
			return err
		}
		pass, err := backupPassphrase(cmd, false)
		if err != nil {
			return err
		}
		options := map[string]any{}
		if pass != "" {
			options["passphrase"] = pass
		}
		return callFiles(t, func(ctx context.Context, api filesAPI) error {
			raw, err := streamIn(ctx, api, "verify", optionsJSON(options), false, file)
			if usePath(err) {
				var res *pb.JsonReport
				if res, err = api.VerifyBackupFile(ctx, &pb.FileOperationRequest{Path: file, OptionsJson: optionsJSON(options)}); err == nil {
					raw = res.GetJson()
				}
			}
			if err != nil {
				return err
			}
			r := decode(raw)
			var text string
			switch {
			case !r.flag("ok"):
				text = "FAILED: " + r.text("error")
			case r.flag("contentVerified"):
				text = fmt.Sprintf("OK: %s records, created %s, content verified", r.text("records"), r.text("createdAt"))
			default:
				text = fmt.Sprintf("OK: %s records, created %s (checksum only; set SSDISKDB_BACKUP_PASSPHRASE to verify encrypted content)", r.text("records"), r.text("createdAt"))
			}
			if err := show(cmd.OutOrStdout(), asJSON, raw, text); err != nil {
				return err
			}
			if !r.flag("ok") {
				return exitCode(1)
			}
			return nil
		})
	})
	passphraseFlag(verify)

	add("export <file.jsonl>", "Export every record as JSON lines", func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		file, err := fileArg("export", "file.jsonl", args)
		if err != nil {
			return err
		}
		return callFiles(t, func(ctx context.Context, api filesAPI) error {
			raw, err := streamOut(ctx, api, "export", "", file)
			if usePath(err) {
				var res *pb.JsonReport
				if res, err = api.ExportData(ctx, &pb.FileOperationRequest{Path: file}); err == nil {
					raw, err = res.GetJson(), engineWroteVisibly(file)
				}
			}
			if err != nil {
				return err
			}
			r := decode(raw)
			return show(cmd.OutOrStdout(), asJSON, raw, fmt.Sprintf("Exported %s records to %s", r.text("records"), r.text("path")))
		})
	})

	imp := add("import <file.jsonl>", "Import JSON lines (overwrites keys)", func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		file, err := fileArg("import", "file.jsonl", args)
		if err != nil {
			return err
		}
		if yes, _ := cmd.Flags().GetBool("yes"); !yes {
			return errors.New("import overwrites keys; add --yes to confirm (--replace also deletes keys that are not in the file)")
		}
		mode := "merge"
		if replace, _ := cmd.Flags().GetBool("replace"); replace {
			mode = "replace"
		}
		return callFiles(t, func(ctx context.Context, api filesAPI) error {
			options := optionsJSON(map[string]any{"mode": mode})
			raw, err := streamIn(ctx, api, "import", options, true, file)
			if usePath(err) {
				var res *pb.JsonReport
				if res, err = api.ImportData(ctx, &pb.FileOperationRequest{Path: file, OptionsJson: options, Confirmed: true}); err == nil {
					raw = res.GetJson()
				}
			}
			if err != nil {
				return err
			}
			r := decode(raw)
			return show(cmd.OutOrStdout(), asJSON, raw, fmt.Sprintf("Imported %s records from %s (%s already expired).", r.text("imported"), r.text("path"), r.text("skippedExpired")))
		})
	})
	imp.Flags().Bool("yes", false, "confirm that keys are overwritten")
	imp.Flags().Bool("replace", false, "also delete keys that are not in the file")

	scan := add("scan [search]", "List keys and values, a page at a time", func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		if len(args) > 1 {
			return errors.New("Usage: ssdiskdb scan [search] [--limit <n>] [--type <type>] [--cursor <cursor>]")
		}
		limit, _ := cmd.Flags().GetUint32("limit")
		kind, _ := cmd.Flags().GetString("type")
		cursor, _ := cmd.Flags().GetString("cursor")
		req := &pb.KeysPageRequest{Limit: limit, Type: kind, Cursor: cursor}
		if len(args) == 1 {
			req.Search = args[0]
		}
		return callFiles(t, func(ctx context.Context, api filesAPI) error {
			page, err := api.KeysPage(ctx, req)
			if err != nil {
				return err
			}
			w := cmd.OutOrStdout()
			if asJSON {
				type entry struct {
					Key   string          `json:"key"`
					Value json.RawMessage `json:"value"`
				}
				out := struct {
					Cursor  *string `json:"cursor"`
					Entries []entry `json:"entries"`
				}{Entries: []entry{}}
				if !page.GetLastPage() && page.GetCursor() != "" {
					c := page.GetCursor()
					out.Cursor = &c
				}
				for _, e := range page.GetEntries() {
					value := json.RawMessage(e.GetValueJson())
					if !json.Valid(value) {
						value = json.RawMessage("null")
					}
					out.Entries = append(out.Entries, entry{e.GetKey(), value})
				}
				raw, _ := json.Marshal(out)
				return printResult(w, string(raw))
			}
			for _, e := range page.GetEntries() {
				value := e.GetValueJson()
				if runes := []rune(value); len(runes) > 120 {
					value = string(runes[:120])
				}
				if _, err := fmt.Fprintf(w, "%s\t%s\n", printable(e.GetKey()), value); err != nil {
					return err
				}
			}
			if !page.GetLastPage() && page.GetCursor() != "" {
				_, err = fmt.Fprintf(w, "-- more: --cursor '%s'\n", page.GetCursor())
			} else {
				_, err = fmt.Fprintln(w, "-- end")
			}
			return err
		})
	})
	scan.Flags().Uint32("limit", 100, "keys per page")
	scan.Flags().String("type", "", "only keys of this type")
	scan.Flags().String("cursor", "", "continue from this cursor")
	return commands
}

// engineWroteVisibly is visibleCheck; tests replace it. Only used with engines
// that do not have the streaming calls (see filestream.go).
var engineWroteVisibly = visibleCheck

// visibleCheck checks that a file the engine reports as written is there
// for this program too. A system service runs the engine as its own user with a
// private /tmp and hidden home folders, so it can write where the caller cannot
// look. (A folder this user cannot enter is not reported: the file may be there.)
func visibleCheck(file string) error {
	if _, err := os.Stat(file); errors.Is(err, fs.ErrNotExist) {
		return fmt.Errorf("the engine reports %s as written, but it is not visible here: the background service runs in its own sandbox (private /tmp, no access to home folders). Write to a folder the service can reach, such as /var/lib/ssdiskdb/backups, or use 'ssdiskdb backups create' and 'ssdiskdb backups fetch'", file)
	}
	return nil
}
