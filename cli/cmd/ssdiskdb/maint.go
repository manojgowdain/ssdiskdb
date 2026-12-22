package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"google.golang.org/grpc"
)

// maintAPI is the part of the engine admin API the maintenance commands use.
type maintAPI interface {
	Info(ctx context.Context, in *pb.InfoRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	Usage(ctx context.Context, in *pb.UsageRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	CheckIntegrity(ctx context.Context, in *pb.CheckIntegrityRequest, opts ...grpc.CallOption) (*pb.JsonReport, error)
	Compact(ctx context.Context, in *pb.Empty, opts ...grpc.CallOption) (*pb.Empty, error)
	SetReadOnly(ctx context.Context, in *pb.SetReadOnlyRequest, opts ...grpc.CallOption) (*pb.Empty, error)
}

// openMaint connects to the engine; tests replace it.
var openMaint = func(t engine.Target) (maintAPI, func() error, error) {
	c, err := engine.Open(t)
	if err != nil {
		return nil, nil, err
	}
	return c, c.Close, nil
}

// exitCode ends the program with that status after the command printed its
// own output (check prints a failing report, then exits 1).
type exitCode int

func (e exitCode) Error() string { return "exit status " + strconv.Itoa(int(e)) }

// withMaint runs fn with an engine connection. Compaction and integrity checks
// of a large database take a while, so the deadline is generous.
func withMaint(t engine.Target, fn func(ctx context.Context, api maintAPI) error) error {
	api, closeFn, err := openMaint(t)
	if err != nil {
		return err
	}
	defer func() { _ = closeFn() }()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	if err := fn(ctx, api); err != nil {
		var exit exitCode
		if errors.As(err, &exit) {
			return err
		}
		return engine.Message(err)
	}
	return nil
}

// maintenanceCommands are info, usage, check, compact, readonly and repair, as in 0.5.
func maintenanceCommands() []*cobra.Command {
	var commands []*cobra.Command
	add := func(use, short string, args cobra.PositionalArgs, run func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error) *cobra.Command {
		var t engine.Target
		var asJSON bool
		cmd := &cobra.Command{Use: use, Short: short, Args: args, RunE: func(cmd *cobra.Command, args []string) error {
			return run(cmd, args, t, asJSON)
		}}
		engineFlags(cmd, &t)
		cmd.Flags().BoolVar(&asJSON, "json", false, "print JSON")
		commands = append(commands, cmd)
		return cmd
	}

	info := add("info", "Show database information", cobra.NoArgs, func(cmd *cobra.Command, _ []string, t engine.Target, _ bool) error {
		countKeys, _ := cmd.Flags().GetBool("count-keys")
		return withMaint(t, func(ctx context.Context, api maintAPI) error {
			res, err := api.Info(ctx, &pb.InfoRequest{CountKeys: countKeys})
			if err != nil {
				return err
			}
			return printResult(cmd.OutOrStdout(), res.GetJson())
		})
	})
	info.Flags().Bool("count-keys", false, "count every key (reads the whole database)")

	usage := add("usage", "Show how storage is used", cobra.NoArgs, func(cmd *cobra.Command, _ []string, t engine.Target, asJSON bool) error {
		top, _ := cmd.Flags().GetInt("top")
		if top < 1 {
			return errors.New("--top must be a positive number")
		}
		return withMaint(t, func(ctx context.Context, api maintAPI) error {
			res, err := api.Usage(ctx, &pb.UsageRequest{OptionsJson: fmt.Sprintf(`{"top":%d}`, top)})
			if err != nil {
				return err
			}
			if asJSON {
				return printResult(cmd.OutOrStdout(), res.GetJson())
			}
			text, err := formatUsage(res.GetJson(), t.DataDir)
			if err != nil {
				return err
			}
			_, err = fmt.Fprintln(cmd.OutOrStdout(), text)
			return err
		})
	})
	usage.Flags().Int("top", 10, "how many of the largest keys to list")

	check := add("check", "Check the database (and rebuild indexes with --repair)", cobra.NoArgs, func(cmd *cobra.Command, _ []string, t engine.Target, _ bool) error {
		repair, _ := cmd.Flags().GetBool("repair")
		return withMaint(t, func(ctx context.Context, api maintAPI) error {
			res, err := api.CheckIntegrity(ctx, &pb.CheckIntegrityRequest{Repair: repair})
			if err != nil {
				return err
			}
			if err := printResult(cmd.OutOrStdout(), res.GetJson()); err != nil {
				return err
			}
			var report struct {
				OK bool `json:"ok"`
			}
			if json.Unmarshal([]byte(res.GetJson()), &report) != nil || !report.OK {
				return exitCode(1)
			}
			return nil
		})
	})
	check.Flags().Bool("repair", false, "rebuild indexes and fix the problems found")

	add("compact", "Compact the data files", cobra.NoArgs, func(cmd *cobra.Command, _ []string, t engine.Target, asJSON bool) error {
		return withMaint(t, func(ctx context.Context, api maintAPI) error {
			if _, err := api.Compact(ctx, &pb.Empty{}); err != nil {
				return err
			}
			return printOutcome(cmd.OutOrStdout(), asJSON, `{"compacted":true}`, "Compaction finished.")
		})
	})

	readonly := add("readonly <on|off>", "Turn read-only mode of the running server on or off", cobra.ArbitraryArgs, func(cmd *cobra.Command, args []string, t engine.Target, asJSON bool) error {
		if len(args) != 1 || (args[0] != "on" && args[0] != "off") {
			return errors.New("Usage: ssdiskdb readonly <on|off> --path <db-folder> (affects the running server)")
		}
		reason, _ := cmd.Flags().GetString("reason")
		on := args[0] == "on"
		return withMaint(t, func(ctx context.Context, api maintAPI) error {
			if _, err := api.SetReadOnly(ctx, &pb.SetReadOnlyRequest{ReadOnly: on, Reason: reason}); err != nil {
				return err
			}
			return printOutcome(cmd.OutOrStdout(), asJSON, fmt.Sprintf(`{"readOnly":%t}`, on), fmt.Sprintf("Read-only mode %s.", args[0]))
		})
	})
	readonly.Flags().String("reason", "", "why writes are refused (shown to clients)")

	repair := add("repair", "Repair the LevelDB files of a stopped database", cobra.NoArgs, func(cmd *cobra.Command, _ []string, t engine.Target, asJSON bool) error {
		if t.DataDir == "" {
			return errors.New("Usage: ssdiskdb repair --path <db-folder> (the server must be stopped)")
		}
		server, _ := cmd.Flags().GetString("server")
		exe, err := serverExecutable(server)
		if err != nil {
			return err
		}
		var stderr bytes.Buffer
		run := exec.Command(exe, "repair", "--path", t.DataDir)
		run.Stdout, run.Stderr = io.Discard, &stderr
		if err := run.Run(); err != nil {
			detail := strings.TrimSpace(stderr.String())
			if detail == "" {
				detail = err.Error()
			}
			return fmt.Errorf("repair failed: %s. If the database is running, stop the server first (ssdiskdb stop or ssdiskdb service stop)", detail)
		}
		return printOutcome(cmd.OutOrStdout(), asJSON, `{"repaired":true}`,
			fmt.Sprintf("LevelDB repair finished for %s. Run 'ssdiskdb check --repair' next to rebuild indexes.", t.DataDir))
	})
	repair.Flags().String("server", "", "ssdiskdb-server executable (default: SSDISKDB_SERVER_BIN, next to ssdiskdb, or on PATH)")
	return commands
}

// printOutcome prints the JSON form with --json, otherwise the sentence.
func printOutcome(w io.Writer, asJSON bool, jsonText, text string) error {
	if asJSON {
		return printResult(w, jsonText)
	}
	_, err := fmt.Fprintln(w, text)
	return err
}

// serverExecutable finds ssdiskdb-server: --server, SSDISKDB_SERVER_BIN, the
// folder of this executable (the install layout of G.8), then PATH.
func serverExecutable(flag string) (string, error) {
	if flag != "" {
		return flag, nil
	}
	if env := os.Getenv("SSDISKDB_SERVER_BIN"); env != "" {
		return env, nil
	}
	name := "ssdiskdb-server"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if self, err := os.Executable(); err == nil {
		candidate := filepath.Join(filepath.Dir(self), name)
		if _, err := os.Stat(candidate); err == nil {
			return candidate, nil
		}
	}
	if found, err := exec.LookPath(name); err == nil {
		return found, nil
	}
	return "", errors.New("cannot find ssdiskdb-server: pass --server <file> or set SSDISKDB_SERVER_BIN")
}

type usageGroup struct {
	Keys  int64   `json:"keys"`
	Bytes float64 `json:"bytes"`
}

type usageReport struct {
	Exact        bool                  `json:"exact"`
	Keys         int64                 `json:"keys"`
	Records      int64                 `json:"records"`
	LogicalBytes float64               `json:"logicalBytes"`
	IndexBytes   float64               `json:"indexBytes"`
	Types        map[string]usageGroup `json:"types"`
	Namespaces   map[string]usageGroup `json:"namespaces"`
	Largest      []struct {
		Key       string  `json:"key"`
		Namespace string  `json:"namespace"`
		Type      string  `json:"type"`
		Bytes     float64 `json:"bytes"`
	} `json:"largest"`
	Expiry struct {
		WithinHour int64 `json:"withinHour"`
		WithinDay  int64 `json:"withinDay"`
		WithinWeek int64 `json:"withinWeek"`
		Later      int64 `json:"later"`
		Never      int64 `json:"never"`
	} `json:"expiry"`
	Disk struct {
		TotalBytes  float64 `json:"totalBytes"`
		DataBytes   float64 `json:"dataBytes"`
		LogBytes    float64 `json:"logBytes"`
		ConfigBytes float64 `json:"configBytes"`
		OtherBytes  float64 `json:"otherBytes"`
	} `json:"disk"`
}

// formatBytes matches the 0.5 CLI: whole bytes, then one decimal.
func formatBytes(value float64) string {
	units := []string{"B", "KB", "MB", "GB", "TB"}
	unit := 0
	for value >= 1024 && unit < len(units)-1 {
		value /= 1024
		unit++
	}
	if unit == 0 {
		return fmt.Sprintf("%.0f %s", value, units[unit])
	}
	return fmt.Sprintf("%.1f %s", value, units[unit])
}

// printable escapes terminal control characters in key names.
func printable(text string) string {
	var b strings.Builder
	for _, r := range text {
		if r < 0x20 || (r >= 0x7f && r <= 0x9f) {
			fmt.Fprintf(&b, "\\x%02x", r)
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// table pads the first column on the right and the others on the left.
func table(rows [][]string) string {
	widths := make([]int, len(rows[0]))
	for _, row := range rows {
		for i, cell := range row {
			if n := len([]rune(cell)); n > widths[i] {
				widths[i] = n
			}
		}
	}
	lines := make([]string, len(rows))
	for r, row := range rows {
		cells := make([]string, len(row))
		for i, cell := range row {
			pad := strings.Repeat(" ", widths[i]-len([]rune(cell)))
			if i == 0 {
				cells[i] = cell + pad
			} else {
				cells[i] = pad + cell
			}
		}
		lines[r] = "  " + strings.Join(cells, "  ")
	}
	return strings.Join(lines, "\n")
}

// formatUsage is the text form of `ssdiskdb usage`, as legacy/node-0.x/cli/usage.ts.
func formatUsage(reportJSON, storagePath string) (string, error) {
	var report usageReport
	if err := json.Unmarshal([]byte(reportJSON), &report); err != nil {
		return "", fmt.Errorf("unexpected usage report: %w", err)
	}
	if storagePath == "" {
		storagePath = "the database"
	}
	share := func(value float64) string {
		if report.LogicalBytes == 0 {
			return "0%"
		}
		return fmt.Sprintf("%d%%", int64(math.Floor(value/report.LogicalBytes*100+0.5)))
	}
	lines := []string{
		"Storage used by " + storagePath,
		"",
		table([][]string{
			{"On disk", formatBytes(report.Disk.TotalBytes)},
			{"  data files", formatBytes(report.Disk.DataBytes)},
			{"  write-ahead log", formatBytes(report.Disk.LogBytes)},
			{"  accounts and settings", formatBytes(report.Disk.ConfigBytes)},
			{"  other", formatBytes(report.Disk.OtherBytes)},
			{"Keys and values, uncompressed", formatBytes(report.LogicalBytes)},
			{"Indexes, uncompressed", formatBytes(report.IndexBytes)},
		}),
		"",
	}
	if !report.Exact {
		lines = append(lines, fmt.Sprintf("Counting stopped after %d records: the figures below are lower bounds.", report.Records), "")
	}
	if report.Keys == 0 {
		return strings.Join(append(lines, "No keys yet."), "\n"), nil
	}
	groupRows := func(groups map[string]usageGroup) [][]string {
		names := make([]string, 0, len(groups))
		for name := range groups {
			names = append(names, name)
		}
		sort.SliceStable(names, func(i, j int) bool {
			if groups[names[i]].Bytes != groups[names[j]].Bytes {
				return groups[names[i]].Bytes > groups[names[j]].Bytes
			}
			return names[i] < names[j]
		})
		rows := make([][]string, 0, len(names))
		for _, name := range names {
			g := groups[name]
			rows = append(rows, []string{printable(name), strconv.FormatInt(g.Keys, 10), formatBytes(g.Bytes), share(g.Bytes)})
		}
		return rows
	}
	lines = append(lines, "By type", table(append([][]string{{"type", "keys", "size", "share"}}, groupRows(report.Types)...)), "")
	if len(report.Namespaces) > 1 {
		lines = append(lines, "By namespace", table(append([][]string{{"namespace", "keys", "size", "share"}}, groupRows(report.Namespaces)...)), "")
	}
	largest := [][]string{{"key", "type", "size"}}
	for _, key := range report.Largest {
		name := key.Key
		if key.Namespace != "Local" {
			name = key.Namespace + " / " + key.Key
		}
		name = printable(name)
		if runes := []rune(name); len(runes) > 60 {
			name = string(runes[:60])
		}
		largest = append(largest, []string{name, key.Type, formatBytes(key.Bytes)})
	}
	lines = append(lines, "Largest keys", table(largest), "")
	lines = append(lines, "Records by time left", table([][]string{
		{"under 1 hour", strconv.FormatInt(report.Expiry.WithinHour, 10)},
		{"1 to 24 hours", strconv.FormatInt(report.Expiry.WithinDay, 10)},
		{"1 to 7 days", strconv.FormatInt(report.Expiry.WithinWeek, 10)},
		{"over 7 days", strconv.FormatInt(report.Expiry.Later, 10)},
		{"never expires", strconv.FormatInt(report.Expiry.Never, 10)},
	}))
	return strings.Join(lines, "\n"), nil
}
