package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"time"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"google.golang.org/grpc"
)

// dataAPI is the part of the engine admin API the data commands use.
type dataAPI interface {
	Catalog(ctx context.Context, in *pb.Empty, opts ...grpc.CallOption) (*pb.CatalogResponse, error)
	CallUnscoped(ctx context.Context, in *pb.CallUnscopedRequest, opts ...grpc.CallOption) (*pb.CallResult, error)
}

// openData connects to the engine; tests replace it.
var openData = func(t engine.Target) (dataAPI, func() error, error) {
	if active.URL != "" {
		client, err := ssdiskdb.New(active.URL)
		if err != nil {
			return nil, nil, err
		}
		return keyData{client}, client.Close, nil
	}
	c, err := engine.Open(t)
	if err != nil {
		return nil, nil, err
	}
	return c, c.Close, nil
}

// engineFlags adds --path, --admin and --token-file, which say which engine to use.
func engineFlags(cmd *cobra.Command, t *engine.Target) {
	cmd.Flags().StringVar(&t.DataDir, "path", "", "the engine's data folder (its admin.token is used)")
	cmd.Flags().StringVar(&t.Admin, "admin", "", "engine admin API host:port (default 127.0.0.1:8973, or SSDISKDB_ENGINE_ADMIN_ADDR)")
	cmd.Flags().StringVar(&t.TokenFile, "token-file", "", "file with the engine admin token (or SSDISKDB_ENGINE_ADMIN_TOKEN_FILE)")
}

// withData runs fn with an engine connection and a request timeout.
func withData(t engine.Target, fn func(ctx context.Context, api dataAPI) error) error {
	api, closeFn, err := openData(t)
	if err != nil {
		return err
	}
	defer func() { _ = closeFn() }()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := fn(ctx, api); err != nil {
		return engine.Message(err)
	}
	return nil
}

// dataOperations lists the catalog's data operations (not the maintenance ones).
func dataOperations(ctx context.Context, api dataAPI) ([]*pb.Operation, error) {
	res, err := api.Catalog(ctx, &pb.Empty{})
	if err != nil {
		return nil, err
	}
	var ops []*pb.Operation
	for _, op := range res.GetOperations() {
		if !op.GetMaintenance() {
			ops = append(ops, op)
		}
	}
	return ops, nil
}

func dbCommand() *cobra.Command {
	db := &cobra.Command{Use: "db", Short: "List and call data methods"}

	var methodsTarget engine.Target
	var asJSON bool
	methods := &cobra.Command{Use: "methods", Short: "List the data methods", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		return withData(methodsTarget, func(ctx context.Context, api dataAPI) error {
			ops, err := dataOperations(ctx, api)
			if err != nil {
				return err
			}
			return printMethods(cmd.OutOrStdout(), ops, asJSON)
		})
	}}
	engineFlags(methods, &methodsTarget)
	methods.Flags().BoolVar(&asJSON, "json", false, "print the catalog as JSON")

	var callTarget engine.Target
	var yes bool
	call := &cobra.Command{
		Use:   "call <method> <JSON-array>",
		Short: "Call a data method with JSON arguments",
		Args: func(_ *cobra.Command, args []string) error {
			if len(args) != 2 {
				return errors.New("usage: ssdiskdb db call <method> '<JSON-array>' [--yes] [--path <path>]")
			}
			return nil
		},
		RunE: func(cmd *cobra.Command, args []string) error {
			name, raw := args[0], args[1]
			var parsed any
			if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
				return errors.New("arguments must be valid JSON")
			}
			if _, ok := parsed.([]any); !ok {
				return errors.New("arguments must be a JSON array")
			}
			return withData(callTarget, func(ctx context.Context, api dataAPI) error {
				needsYes := slices.Contains(confirmed, name)
				if active.URL == "" { // an API key cannot read the catalog; the engine refuses unknown methods itself
					ops, err := dataOperations(ctx, api)
					if err != nil {
						return err
					}
					at := slices.IndexFunc(ops, func(op *pb.Operation) bool { return op.GetName() == name })
					if at < 0 {
						return fmt.Errorf("unknown data method %q: see 'ssdiskdb db methods'", name)
					}
					needsYes = ops[at].GetRequiresConfirmation()
				}
				if needsYes && !yes {
					return fmt.Errorf("%s requires --yes because it can change or remove data", name)
				}
				res, err := api.CallUnscoped(ctx, &pb.CallUnscopedRequest{Method: name, ArgsJson: raw, Confirmed: yes})
				if err != nil {
					return err
				}
				return printResult(cmd.OutOrStdout(), res.GetResultJson())
			})
		},
	}
	engineFlags(call, &callTarget)
	call.Flags().BoolVar(&yes, "yes", false, "confirm a method that changes or removes data")

	db.AddCommand(methods, call)
	return db
}

func printMethods(w io.Writer, ops []*pb.Operation, asJSON bool) error {
	if asJSON {
		type entry struct {
			Name                 string `json:"name"`
			Category             string `json:"category"`
			ReadOnly             bool   `json:"readOnly"`
			RequiresConfirmation bool   `json:"requiresConfirmation,omitempty"`
			AdminOnly            bool   `json:"adminOnly,omitempty"`
			DashboardVisible     bool   `json:"dashboardVisible,omitempty"`
			ExampleArgs          any    `json:"exampleArgs"`
		}
		out := make([]entry, 0, len(ops))
		for _, op := range ops {
			var example any = []any{}
			if s := op.GetExampleArgsJson(); s != "" {
				_ = json.Unmarshal([]byte(s), &example) // a bad example stays []
			}
			out = append(out, entry{op.GetName(), op.GetCategory(), op.GetReadOnly(), op.GetRequiresConfirmation(), op.GetAdminOnly(), op.GetDashboardVisible(), example})
		}
		data, err := json.MarshalIndent(out, "", "  ")
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(w, string(data))
		return err
	}
	for _, op := range ops {
		access := "write"
		if op.GetReadOnly() {
			access = "read"
		}
		confirm := ""
		if op.GetRequiresConfirmation() {
			confirm = " (requires --yes)"
		}
		if _, err := fmt.Fprintf(w, "%-22s %s [%s]%s\n", op.GetCategory(), op.GetName(), access, confirm); err != nil {
			return err
		}
	}
	return nil
}

// printResult prints a result as indented JSON, as the 0.5 CLI did.
func printResult(w io.Writer, resultJSON string) error {
	if resultJSON == "" {
		_, err := fmt.Fprintln(w, "null")
		return err
	}
	var buf bytes.Buffer
	if err := json.Indent(&buf, []byte(resultJSON), "", "  "); err != nil {
		buf.Reset()
		buf.WriteString(resultJSON)
	}
	_, err := fmt.Fprintln(w, buf.String())
	return err
}

// printPlain prints a scalar result the way console.log does: strings
// without quotes, numbers and booleans as they are.
func printPlain(w io.Writer, resultJSON string) error {
	var s string
	if json.Unmarshal([]byte(resultJSON), &s) == nil {
		_, err := fmt.Fprintln(w, s)
		return err
	}
	if resultJSON == "" {
		resultJSON = "null"
	}
	_, err := fmt.Fprintln(w, resultJSON)
	return err
}

var wholeMillis = regexp.MustCompile(`^\d+$`)

// ttlCommand is ttl <key>, expire <key> <milliseconds> or persist <key>.
func ttlCommand(name string) *cobra.Command {
	use, want := name+" <key>", 1
	if name == "expire" {
		use, want = "expire <key> <milliseconds>", 2
	}
	short := map[string]string{
		"ttl":     "Print a key's time to live in milliseconds (-1: none, -2: missing)",
		"expire":  "Set a key's time to live in milliseconds",
		"persist": "Remove a key's time to live",
	}[name]
	var target engine.Target
	cmd := &cobra.Command{
		Use:   use,
		Short: short,
		Args: func(_ *cobra.Command, args []string) error {
			if len(args) != want {
				return errors.New("usage is ttl <key>, expire <key> <milliseconds>, or persist <key>, each with [--path <path>]")
			}
			return nil
		},
		RunE: func(cmd *cobra.Command, args []string) error {
			callArgs := []any{args[0]}
			if name == "expire" {
				ms, err := strconv.ParseInt(args[1], 10, 64)
				if !wholeMillis.MatchString(args[1]) || err != nil || ms > 1<<53-1 {
					return errors.New("TTL operation failed: TTL must be a non-negative whole number of milliseconds")
				}
				callArgs = append(callArgs, ms)
			}
			raw, err := json.Marshal(callArgs)
			if err != nil {
				return err
			}
			err = withData(target, func(ctx context.Context, api dataAPI) error {
				res, err := api.CallUnscoped(ctx, &pb.CallUnscopedRequest{Method: name, ArgsJson: string(raw)})
				if err != nil {
					return err
				}
				return printPlain(cmd.OutOrStdout(), res.GetResultJson())
			})
			if err != nil {
				return fmt.Errorf("TTL operation failed: %w", err)
			}
			return nil
		},
	}
	engineFlags(cmd, &target)
	return cmd
}
