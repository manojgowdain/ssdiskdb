package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"google.golang.org/grpc"
)

// backupsAPI is the admin call behind `ssdiskdb backups`.
type backupsAPI interface {
	ManageBackups(ctx context.Context, in *pb.ManageBackupsRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
}

// openBackups connects to the engine; tests replace it.
var openBackups = func(t engine.Target) (backupsAPI, func() error, error) {
	c, err := engine.Open(t)
	if err != nil {
		return nil, nil, err
	}
	return c, c.Close, nil
}

type backupsRun struct {
	target engine.Target
	asJSON bool
	pass   string // --passphrase-file, read through the command's flags
}

// manage runs one ManageBackups action and decodes its JSON result.
func (b *backupsRun) manage(action string, input map[string]any, confirmed bool) (json.RawMessage, error) {
	api, closeFn, err := openBackups(b.target)
	if err != nil {
		return nil, err
	}
	defer func() { _ = closeFn() }()
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Hour)
	defer cancel()
	raw, _ := json.Marshal(input)
	res, err := api.ManageBackups(ctx, &pb.ManageBackupsRequest{Action: action, InputJson: string(raw), Confirmed: confirmed})
	if err != nil {
		return nil, engine.Message(err)
	}
	return json.RawMessage(res.GetJson()), nil
}

// done prints the result as JSON with --json (or {"ok":true} when there is none), else the text.
func (b *backupsRun) done(cmd *cobra.Command, result json.RawMessage, text string) error {
	if b.asJSON {
		if len(result) == 0 || string(result) == "null" {
			result = json.RawMessage(`{"ok":true}`)
		}
		return printResult(cmd.OutOrStdout(), string(result))
	}
	_, err := fmt.Fprintln(cmd.OutOrStdout(), text)
	return err
}

// passphrase reads the inherited --passphrase-file, else SSDISKDB_BACKUP_PASSPHRASE.
func (b *backupsRun) passphrase(cmd *cobra.Command, required bool) (string, error) {
	return backupPassphrase(cmd, required)
}

type backupSchedule struct {
	Enabled         bool   `json:"enabled"`
	IntervalMinutes int64  `json:"intervalMinutes"`
	Keep            int64  `json:"keep"`
	Upload          bool   `json:"upload"`
	Encrypted       bool   `json:"encrypted,omitempty"`
	LastRunAt       string `json:"lastRunAt,omitempty"`
	LastError       string `json:"lastError,omitempty"`
}

type backupOverview struct {
	Directory string         `json:"directory"`
	Schedule  backupSchedule `json:"schedule"`
	Storage   *struct {
		Endpoint string `json:"endpoint"`
		Bucket   string `json:"bucket"`
	} `json:"storage"`
	StorageError string `json:"storageError"`
	Backups      []struct {
		Name      string   `json:"name"`
		Bytes     float64  `json:"bytes"`
		Places    []string `json:"places"`
		Encrypted bool     `json:"encrypted"`
		Error     string   `json:"error"`
	} `json:"backups"`
}

// formatOverview is the text of `ssdiskdb backups list`, as legacy/node-0.x/cli/backups.ts.
func formatOverview(raw json.RawMessage) (string, error) {
	var o backupOverview
	if err := json.Unmarshal(raw, &o); err != nil {
		return "", fmt.Errorf("unexpected backup list: %w", err)
	}
	head := "Backups in " + o.Directory
	if o.Storage != nil {
		host := o.Storage.Endpoint
		if u, err := url.Parse(o.Storage.Endpoint); err == nil && u.Host != "" {
			host = u.Host
		}
		head += fmt.Sprintf(" and %s (%s)", o.Storage.Bucket, host)
	}
	lines := []string{head, ""}
	if len(o.Backups) == 0 {
		lines = append(lines, "  None yet. Take one with: ssdiskdb backups create")
	}
	for _, b := range o.Backups {
		places := make([]string, len(b.Places))
		for i, p := range b.Places {
			places[i] = map[bool]string{true: "here", false: "storage"}[p == "local"]
		}
		var notes []string
		if b.Encrypted {
			notes = append(notes, "encrypted")
		}
		if b.Error != "" {
			notes = append(notes, "damaged: "+b.Error)
		}
		line := fmt.Sprintf("  %s  %9s  %s", b.Name, formatBytes(b.Bytes), strings.Join(places, " + "))
		if len(notes) > 0 {
			line += "  (" + strings.Join(notes, ", ") + ")"
		}
		lines = append(lines, line)
	}
	if o.StorageError != "" {
		lines = append(lines, "", "Connected storage does not answer: "+o.StorageError)
	}
	s := o.Schedule
	if s.Enabled {
		extra := ""
		if s.Upload {
			extra += ", uploaded"
		}
		if s.Encrypted {
			extra += ", encrypted"
		}
		lines = append(lines, "", fmt.Sprintf("Schedule: every %d min, keeping %d%s. It runs while 'ssdiskdb start' or the service runs.", s.IntervalMinutes, s.Keep, extra))
	} else {
		lines = append(lines, "", "Schedule: off")
	}
	if s.LastRunAt != "" {
		last := "Last scheduled backup: " + s.LastRunAt
		if s.LastError != "" {
			last += " (failed: " + s.LastError + ")"
		}
		lines = append(lines, last)
	}
	return strings.Join(lines, "\n"), nil
}

var wholeNumber = regexp.MustCompile(`^\d+$`)

func backupsCommand() *cobra.Command {
	b := &backupsRun{}
	parent := &cobra.Command{
		Use:   "backups",
		Short: "Manage backups and copies in S3-compatible storage",
		Long: `Manage the engine's backup folder, its schedule and copies in S3-compatible storage.

Endpoints for connect:
  AWS S3         leave out --endpoint; give --region (the bucket's region)
  Cloudflare R2  https://<account-id>.r2.cloudflarestorage.com   (region: auto)
  Backblaze B2   https://s3.<region>.backblazeb2.com
  MinIO          http://localhost:9000                           (region: us-east-1)

Keys come from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, and AWS_SESSION_TOKEN
for temporary credentials (these expire, so scheduled uploads stop with them).
Backups larger than 64 MiB are uploaded in parts, so there is no 5 GiB limit.`,
		Args: cobra.NoArgs,
	}
	flags := parent.PersistentFlags()
	flags.StringVar(&b.target.DataDir, "path", "", "the engine's data folder (its admin.token is used)")
	flags.StringVar(&b.target.Admin, "admin", "", "engine admin API host:port (default 127.0.0.1:8973, or SSDISKDB_ENGINE_ADMIN_ADDR)")
	flags.StringVar(&b.target.TokenFile, "token-file", "", "file with the engine admin token (or SSDISKDB_ENGINE_ADMIN_TOKEN_FILE)")
	parent.PersistentFlags().BoolVar(&b.asJSON, "json", false, "print JSON")
	parent.PersistentFlags().StringVar(&b.pass, "passphrase-file", "", "passphrase of an encrypted backup (or SSDISKDB_BACKUP_PASSPHRASE)")

	list := func(cmd *cobra.Command, _ []string) error {
		raw, err := b.manage("list", map[string]any{}, false)
		if err != nil {
			return err
		}
		if b.asJSON {
			return b.done(cmd, raw, "")
		}
		text, err := formatOverview(raw)
		if err != nil {
			return err
		}
		return b.done(cmd, raw, text)
	}
	parent.RunE = list
	parent.AddCommand(&cobra.Command{Use: "list", Short: "Backups here and in the connected storage", Args: cobra.NoArgs, RunE: list})

	named := func(action string, args []string) (string, error) {
		if len(args) != 1 {
			return "", fmt.Errorf("Usage: ssdiskdb backups %s <name>", action)
		}
		return args[0], nil
	}
	confirm := func(cmd *cobra.Command, what string) error {
		if yes, _ := cmd.Flags().GetBool("yes"); !yes {
			return errors.New(what + " Add --yes to confirm.")
		}
		return nil
	}

	create := &cobra.Command{Use: "create", Short: "Take a backup now", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		encrypt, _ := cmd.Flags().GetBool("encrypt")
		upload, _ := cmd.Flags().GetBool("upload")
		input := map[string]any{"upload": upload}
		if encrypt {
			pass, err := b.passphrase(cmd, true)
			if err != nil {
				return err
			}
			input["passphrase"] = pass
		}
		raw, err := b.manage("create", input, false)
		if err != nil {
			return err
		}
		r := decode(string(raw))
		bytes, _ := r["bytes"].(float64)
		extra := ""
		if upload {
			extra = ", uploaded"
		}
		return b.done(cmd, raw, fmt.Sprintf("Backup %s: %s records, %s%s", r.text("name"), r.text("records"), formatBytes(bytes), extra))
	}}
	create.Flags().Bool("encrypt", false, "encrypt with the backup passphrase")
	create.Flags().Bool("upload", false, "also copy it to the connected storage")

	for _, c := range []struct{ action, short, done string }{
		{"upload", "Copy a backup to the connected storage", "Uploaded"},
		{"fetch", "Copy a backup from the connected storage", "Fetched"},
	} {
		c := c
		parent.AddCommand(&cobra.Command{Use: c.action + " <name>", Short: c.short, Args: cobra.ArbitraryArgs, RunE: func(cmd *cobra.Command, args []string) error {
			name, err := named(c.action, args)
			if err != nil {
				return err
			}
			raw, err := b.manage(c.action, map[string]any{"name": name}, false)
			if err != nil {
				return err
			}
			return b.done(cmd, raw, c.done+" "+name)
		}})
	}

	restore := &cobra.Command{Use: "restore <name>", Short: "Restore a backup (saves the current data first)", Args: cobra.ArbitraryArgs, RunE: func(cmd *cobra.Command, args []string) error {
		name, err := named("restore", args)
		if err != nil {
			return err
		}
		mode := "replace"
		what := fmt.Sprintf("This replaces all current data with %s.", name)
		if merge, _ := cmd.Flags().GetBool("merge"); merge {
			mode = "merge"
			what = fmt.Sprintf("This overwrites the keys that are in %s.", name)
		}
		if err := confirm(cmd, what); err != nil {
			return err
		}
		input := map[string]any{"name": name, "mode": mode}
		pass, err := b.passphrase(cmd, false)
		if err != nil {
			return err
		}
		if pass != "" {
			input["passphrase"] = pass
		}
		raw, err := b.manage("restore", input, true)
		if err != nil {
			return err
		}
		r := decode(string(raw))
		return b.done(cmd, raw, fmt.Sprintf("Restored %s records (%s). The data from before is in %s", r.text("restored"), mode, r.text("safetyBackup")))
	}}
	restore.Flags().Bool("yes", false, "confirm")
	restore.Flags().Bool("merge", false, "keep keys that are not in the backup")

	del := &cobra.Command{Use: "delete <name>", Short: "Delete a backup", Args: cobra.ArbitraryArgs, RunE: func(cmd *cobra.Command, args []string) error {
		name, err := named("delete", args)
		if err != nil {
			return err
		}
		place, where := "local", "this server"
		if remote, _ := cmd.Flags().GetBool("remote"); remote {
			place, where = "remote", "the connected storage"
		}
		if err := confirm(cmd, fmt.Sprintf("This deletes %s from %s for good.", name, where)); err != nil {
			return err
		}
		raw, err := b.manage("delete", map[string]any{"name": name, "place": place}, false)
		if err != nil {
			return err
		}
		return b.done(cmd, raw, "Deleted "+name)
	}}
	del.Flags().Bool("yes", false, "confirm")
	del.Flags().Bool("remote", false, "delete the copy in the connected storage")

	schedule := &cobra.Command{Use: "schedule", Short: "Back up on a schedule (--every <minutes> [--keep <n>] [--upload], or --off)", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		whole := func(flag string, fallback int64, hasFallback bool) (int64, error) {
			raw, _ := cmd.Flags().GetString(flag)
			if raw == "" && hasFallback {
				return fallback, nil
			}
			if !wholeNumber.MatchString(raw) {
				return 0, fmt.Errorf("--%s needs a whole number", flag)
			}
			return strconv.ParseInt(raw, 10, 64)
		}
		off, _ := cmd.Flags().GetBool("off")
		every, _ := cmd.Flags().GetString("every")
		if !off && !wholeNumber.MatchString(every) {
			return errors.New("--every needs a whole number")
		}
		raw, err := b.manage("list", map[string]any{}, false)
		if err != nil {
			return err
		}
		var current struct {
			Schedule backupSchedule `json:"schedule"`
		}
		_ = json.Unmarshal(raw, &current)
		next := current.Schedule
		next.Encrypted, next.LastRunAt, next.LastError = false, "", ""
		if off {
			next.Enabled = false
		} else {
			interval, _ := strconv.ParseInt(every, 10, 64)
			keep, err := whole("keep", current.Schedule.Keep, true)
			if err != nil {
				return err
			}
			upload, _ := cmd.Flags().GetBool("upload")
			next = backupSchedule{Enabled: true, IntervalMinutes: interval, Keep: keep, Upload: upload}
		}
		if _, err := b.manage("schedule", map[string]any{"schedule": next}, false); err != nil {
			return err
		}
		out, _ := json.Marshal(next)
		if !next.Enabled {
			return b.done(cmd, out, "Scheduled backups are off.")
		}
		return b.done(cmd, out, fmt.Sprintf("Backing up every %d min, keeping %d, while the server runs.", next.IntervalMinutes, next.Keep))
	}}
	schedule.Flags().String("every", "", "minutes between backups")
	schedule.Flags().String("keep", "", "how many scheduled backups to keep")
	schedule.Flags().Bool("upload", false, "copy each one to the connected storage")
	schedule.Flags().Bool("off", false, "turn scheduled backups off")

	connect := &cobra.Command{Use: "connect", Short: "Connect S3-compatible storage (keys from AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY)", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		id, secret := os.Getenv("AWS_ACCESS_KEY_ID"), os.Getenv("AWS_SECRET_ACCESS_KEY")
		if id == "" || secret == "" {
			return errors.New("connect reads the storage keys from the environment: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY (other users could read keys on the command line)")
		}
		storage := map[string]any{"accessKeyId": id, "secretAccessKey": secret}
		if token := os.Getenv("AWS_SESSION_TOKEN"); token != "" {
			storage["sessionToken"] = token
		}
		for _, flag := range []string{"region", "bucket"} {
			value, _ := cmd.Flags().GetString(flag)
			if value == "" {
				return fmt.Errorf("--%s is required. See: ssdiskdb backups --help", flag)
			}
			storage[flag] = value
		}
		endpoint, _ := cmd.Flags().GetString("endpoint")
		if endpoint == "" && storage["region"] == "auto" {
			return errors.New("--endpoint is required for Cloudflare R2 (only AWS S3 can be found from the region alone). See: ssdiskdb backups --help")
		}
		if endpoint != "" {
			storage["endpoint"] = endpoint
		}
		if addressing, _ := cmd.Flags().GetString("addressing"); addressing != "" {
			storage["addressing"] = addressing
		}
		storage["prefix"], _ = cmd.Flags().GetString("folder")
		raw, err := b.manage("connect", map[string]any{"storage": storage}, false)
		if err != nil {
			return err
		}
		_ = raw
		return b.done(cmd, json.RawMessage(`{"connected":true}`), fmt.Sprintf("Connected to %s. The keys can write, list and delete.", storage["bucket"]))
	}}
	connect.Flags().String("endpoint", "", "storage URL (leave out for AWS S3: https://s3.<region>.amazonaws.com)")
	connect.Flags().String("addressing", "", "virtual (bucket in the host name) or path (bucket in the path); default: virtual for AWS, path elsewhere")
	connect.Flags().String("region", "", "region (auto for Cloudflare R2)")
	connect.Flags().String("bucket", "", "bucket name")
	connect.Flags().String("folder", "", "folder (prefix) in the bucket")

	parent.AddCommand(create, restore, del, schedule, connect, &cobra.Command{
		Use: "disconnect", Short: "Forget the storage keys; stored backups stay", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			raw, err := b.manage("disconnect", map[string]any{}, false)
			if err != nil {
				return err
			}
			return b.done(cmd, raw, "Disconnected. Backups already in the bucket stay there.")
		},
	})
	return parent
}
