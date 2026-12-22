package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/manojgowdain/ssdiskdb/cli/internal/migrate"
	"github.com/manojgowdain/ssdiskdb/cli/internal/resp"
	"github.com/spf13/cobra"
)

// progressOut receives progress lines, so --json output stays clean.
var progressOut io.Writer = os.Stderr

// openNativeTarget writes into the engine through its admin API; tests replace it.
var openNativeTarget = func(t engine.Target) (migrate.Target, error) {
	resolved, err := engine.Resolve(t)
	if err != nil {
		return nil, err
	}
	c, err := engine.Open(t)
	if err != nil {
		return nil, err
	}
	call := func(method string, args []any) (json.RawMessage, error) {
		raw, err := json.Marshal(args)
		if err != nil {
			return nil, err
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
		defer cancel()
		res, err := c.CallUnscoped(ctx, &pb.CallUnscopedRequest{Method: method, ArgsJson: string(raw), Confirmed: true})
		if err != nil {
			return nil, engine.Message(err)
		}
		return json.RawMessage(res.GetResultJson()), nil
	}
	return &migrate.NativeTarget{Call: call, Desc: "ssdiskdb engine at " + resolved.Admin, OnClose: c.Close}, nil
}

func migrateCommand() *cobra.Command {
	var target engine.Target
	parent := &cobra.Command{
		Use:   "migrate",
		Short: "Copy Redis data into SSDiskDB, verify it, and check which commands an application uses",
		Long: `Redis migration. Source and target URLs may also come from SSDISKDB_MIGRATE_SOURCE and
SSDISKDB_MIGRATE_TARGET (redis://[user:password@]host:port[/db], rediss:// for TLS).

  migrate commands --source <url>    List the commands your Redis has served and which SSDiskDB lacks
  migrate redis --source <url> [--target <url> | --path <db-folder>] [--dry-run]
        [--on-conflict skip|overwrite|fail] [--match <glob>] [--batch <n>] [--retries <n>]
        [--verify] [--report <file.json>]
                                     Copy strings, hashes, lists, sets and sorted sets with their TTLs
  migrate verify --source <url> [--target <url> | --path <db-folder>] [--ttl-tolerance <ms>]
                                     Compare every key: presence, type, value and expiry

Without --target the data goes into the engine through its admin API (--path, --admin, --token-file).`,
		Args: cobra.NoArgs,
		RunE: func(*cobra.Command, []string) error {
			return errors.New("usage: ssdiskdb migrate <redis|verify|commands> --source redis://host:6379 [--target redis://host:port | --path <db-folder>] (see --help)")
		},
	}
	flags := parent.PersistentFlags()
	flags.String("source", "", "Redis URL to read from (or SSDISKDB_MIGRATE_SOURCE)")
	flags.String("target", "", "Redis-protocol URL to write to (or SSDISKDB_MIGRATE_TARGET); default: the engine")
	flags.Bool("json", false, "print JSON")
	flags.String("match", "", "only keys matching this glob")
	flags.String("batch", "", "keys per SCAN batch (default 500)")
	flags.String("ttl-tolerance", "", "largest allowed expiry difference in ms when verifying (default 5000)")
	flags.String("report", "", "also write the JSON report to this file")
	flags.StringVar(&target.DataDir, "path", "", "the engine's data folder (its admin.token is used)")
	flags.StringVar(&target.Admin, "admin", "", "engine admin API host:port (default 127.0.0.1:8973)")
	flags.StringVar(&target.TokenFile, "token-file", "", "file with the engine admin token")

	flag := func(cmd *cobra.Command, name, env string) string {
		v, _ := cmd.Flags().GetString(name)
		if v == "" && env != "" {
			v = os.Getenv(env)
		}
		return v
	}
	whole := func(cmd *cobra.Command, name string, fallback int) (int, error) {
		raw, _ := cmd.Flags().GetString(name)
		if raw == "" {
			return fallback, nil
		}
		n, err := strconv.Atoi(raw)
		if err != nil || n < 0 {
			return 0, fmt.Errorf("--%s must be a whole number", name)
		}
		return n, nil
	}
	source := func(cmd *cobra.Command) (*migrate.Source, error) {
		url := flag(cmd, "source", "SSDISKDB_MIGRATE_SOURCE")
		if url == "" {
			return nil, errors.New("--source redis://host:6379 is required (or SSDISKDB_MIGRATE_SOURCE)")
		}
		c, err := resp.Dial(url, 30*time.Second)
		if err != nil {
			return nil, err
		}
		return &migrate.Source{Client: c}, nil
	}
	openTarget := func(cmd *cobra.Command) (migrate.Target, error) {
		if url := flag(cmd, "target", "SSDISKDB_MIGRATE_TARGET"); url != "" {
			c, err := resp.Dial(url, 30*time.Second)
			if err != nil {
				return nil, err
			}
			return &migrate.RespTarget{Client: c}, nil
		}
		t, err := openNativeTarget(target)
		if err != nil {
			return nil, engine.Message(err)
		}
		return t, nil
	}
	asJSON := func(cmd *cobra.Command) bool { v, _ := cmd.Flags().GetBool("json"); return v }
	writeReport := func(cmd *cobra.Command, report any) error {
		file, _ := cmd.Flags().GetString("report")
		if file == "" {
			return nil
		}
		abs, err := filepath.Abs(file)
		if err != nil {
			return err
		}
		data, _ := json.MarshalIndent(report, "", "  ")
		return os.WriteFile(abs, append(data, '\n'), 0o600)
	}
	printJSON := func(w io.Writer, v any) error {
		data, _ := json.MarshalIndent(v, "", "  ")
		_, err := fmt.Fprintln(w, string(data))
		return err
	}

	commands := &cobra.Command{Use: "commands", Short: "List the commands a Redis has served and which SSDiskDB lacks", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			src, err := source(cmd)
			if err != nil {
				return err
			}
			defer func() { _ = src.Client.Close() }()
			report, err := migrate.AnalyzeCommands(src)
			if err != nil {
				return err
			}
			w := cmd.OutOrStdout()
			if asJSON(cmd) {
				return printJSON(w, report)
			}
			_, _ = fmt.Fprintf(w, "Commands used on %s (from INFO commandstats):\n", report.Source)
			for _, u := range report.Commands {
				state := "ok         "
				if !u.Supported {
					state = "UNSUPPORTED"
				}
				_, _ = fmt.Fprintf(w, "  %s  %-20s %d calls\n", state, u.Command, u.Calls)
			}
			if len(report.Unsupported) == 0 {
				_, _ = fmt.Fprintln(w, "Every command this Redis has served is implemented by SSDiskDB's RESP listener.")
			} else {
				_, _ = fmt.Fprintf(w, "%d command(s) are not implemented; change the code that sends them (or use the native API) before switching.\n", len(report.Unsupported))
			}
			_, err = fmt.Fprintln(w, report.Note)
			return err
		}}

	verifyOptions := func(cmd *cobra.Command) (migrate.VerifyOptions, error) {
		batch, err := whole(cmd, "batch", 500)
		if err != nil {
			return migrate.VerifyOptions{}, err
		}
		tolerance, err := whole(cmd, "ttl-tolerance", 5000)
		if err != nil {
			return migrate.VerifyOptions{}, err
		}
		o := migrate.VerifyOptions{Match: flag(cmd, "match", ""), BatchSize: batch, TTLToleranceMs: int64(tolerance)}
		if tolerance == 0 {
			o.TTLToleranceMs = -1
		}
		return o, nil
	}

	verify := &cobra.Command{Use: "verify", Short: "Compare every key: presence, type, value and expiry", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			o, err := verifyOptions(cmd)
			if err != nil {
				return err
			}
			src, err := source(cmd)
			if err != nil {
				return err
			}
			defer func() { _ = src.Client.Close() }()
			dst, err := openTarget(cmd)
			if err != nil {
				return err
			}
			defer func() { _ = dst.Close() }()
			report, err := migrate.Verify(src, dst, o)
			if err != nil {
				return fmt.Errorf("migrate failed: %w", err)
			}
			if err := writeReport(cmd, report); err != nil {
				return err
			}
			if asJSON(cmd) {
				err = printJSON(cmd.OutOrStdout(), report)
			} else {
				printVerification(cmd.OutOrStdout(), report)
			}
			if err == nil && !report.OK {
				return exitCode(1)
			}
			return err
		}}

	redis := &cobra.Command{Use: "redis", Short: "Copy strings, hashes, lists, sets and sorted sets with their TTLs", Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			batch, err := whole(cmd, "batch", 500)
			if err != nil {
				return err
			}
			retries, err := whole(cmd, "retries", 3)
			if err != nil {
				return err
			}
			conflict, _ := cmd.Flags().GetString("on-conflict")
			if conflict != "skip" && conflict != "overwrite" && conflict != "fail" {
				return errors.New("--on-conflict must be skip, overwrite or fail")
			}
			dryRun, _ := cmd.Flags().GetBool("dry-run")
			doVerify, _ := cmd.Flags().GetBool("verify")
			vo, err := verifyOptions(cmd)
			if err != nil {
				return err
			}
			src, err := source(cmd)
			if err != nil {
				return err
			}
			defer func() { _ = src.Client.Close() }()
			dst, err := openTarget(cmd)
			if err != nil {
				return err
			}
			defer func() { _ = dst.Close() }()
			jsonOut := asJSON(cmd)
			verb, did := "Migrating", "migrated"
			if dryRun {
				verb, did = "Dry run: reading", "migratable"
			}
			_, _ = fmt.Fprintf(progressOut, "%s %s -> %s (on conflict: %s)\n", verb, src.Description(), dst.Description(), conflict)
			o := migrate.Options{Match: flag(cmd, "match", ""), BatchSize: batch, Retries: retries, DryRun: dryRun, OnConflict: conflict}
			if retries == 0 {
				o.Retries = -1
			}
			if !jsonOut {
				o.OnProgress = func(t migrate.Totals) {
					_, _ = fmt.Fprintf(progressOut, "  scanned %d, %s %d, skipped %d, failed %d, unsupported %d\n", t.Scanned, did, t.Migrated, t.SkippedExisting, t.Failed, t.Unsupported)
				}
			}
			report, err := migrate.Migrate(src, dst, o)
			if err != nil {
				return fmt.Errorf("migrate failed: %w", err)
			}
			var verification *migrate.VerifyReport
			if doVerify && !dryRun {
				if verification, err = migrate.Verify(src, dst, vo); err != nil {
					return fmt.Errorf("migrate failed: %w", err)
				}
			}
			var out any = report
			if verification != nil {
				out = map[string]any{"migration": report, "verification": verification}
			}
			if err := writeReport(cmd, out); err != nil {
				return err
			}
			w := cmd.OutOrStdout()
			if jsonOut {
				if err := printJSON(w, out); err != nil {
					return err
				}
			} else {
				t := report.Totals
				finished, would := "Migration finished", "migrated"
				if dryRun {
					finished, would = "Dry run finished", "would migrate"
				}
				byType, _ := json.Marshal(report.ByType)
				_, _ = fmt.Fprintf(w, "%s in %d ms\n", finished, report.DurationMs)
				_, _ = fmt.Fprintf(w, "  scanned %d | %s %d %s | skipped (already in target) %d | expired %d | vanished %d | failed %d | unsupported %d\n",
					t.Scanned, would, t.Migrated, byType, t.SkippedExisting, t.Expired, t.Vanished, t.Failed, t.Unsupported)
				for i, u := range report.Unsupported {
					if i == 20 {
						break
					}
					_, _ = fmt.Fprintf(w, "  unsupported: %s (%s)\n", u.Key, u.Type)
				}
				for i, f := range report.Failed {
					if i == 20 {
						break
					}
					_, _ = fmt.Fprintf(w, "  failed: %s %s: %s\n", f.Key, f.Type, f.Error)
				}
				if file, _ := cmd.Flags().GetString("report"); file != "" && len(report.Unsupported)+len(report.Failed) > 40 {
					_, _ = fmt.Fprintf(w, "  full lists in %s\n", file)
				}
				if report.Aborted {
					_, _ = fmt.Fprintln(w, "  aborted: a key already existed in the target (--on-conflict fail)")
				}
				if verification != nil {
					printVerification(w, verification)
				}
			}
			if report.Totals.Failed > 0 || report.Aborted || (verification != nil && !verification.OK) {
				return exitCode(1)
			}
			return nil
		}}
	redis.Flags().Bool("dry-run", false, "read and classify everything, write nothing")
	redis.Flags().String("on-conflict", "skip", "skip, overwrite or fail when a key already exists in the target")
	redis.Flags().String("retries", "", "attempts per key after the first failure (default 3)")
	redis.Flags().Bool("verify", false, "verify every key after copying")

	parent.AddCommand(commands, redis, verify)
	return parent
}

func printVerification(w io.Writer, r *migrate.VerifyReport) {
	state := "OK"
	if !r.OK {
		state = "DIFFERENCES FOUND"
	}
	c := r.Counts
	_, _ = fmt.Fprintf(w, "Verification: %s - source keys %d, target keys %d, checked %d, matched %d\n", state, r.SourceKeys, r.TargetKeys, r.Checked, r.Matched)
	_, _ = fmt.Fprintf(w, "  missing %d | type mismatch %d | value mismatch %d | ttl mismatch %d | unsupported %d\n", c["missing"], c["typeMismatch"], c["valueMismatch"], c["ttlMismatch"], c["unsupported"])
	lines := []string{}
	for i, k := range r.Missing {
		if i < 10 {
			lines = append(lines, "  missing: "+k)
		}
	}
	for i, v := range r.ValueMismatch {
		if i < 10 {
			lines = append(lines, fmt.Sprintf("  differs: %s: %s", v.Key, v.Detail))
		}
	}
	for i, v := range r.TypeMismatch {
		if i < 10 {
			lines = append(lines, fmt.Sprintf("  type: %s: %s -> %s", v.Key, v.Source, v.Target))
		}
	}
	for i, v := range r.TTLMismatch {
		if i < 10 {
			lines = append(lines, fmt.Sprintf("  ttl: %s: %d -> %d ms", v.Key, v.SourceTTLMs, v.TargetTTLMs))
		}
	}
	if len(lines) > 0 {
		_, _ = fmt.Fprintln(w, strings.Join(lines, "\n"))
	}
}
