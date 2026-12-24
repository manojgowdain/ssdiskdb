package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/engine"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
)

// isMissing reports the wire form of "no value".
func isMissing(raw string) bool {
	var tagged map[string]any
	return json.Unmarshal([]byte(raw), &tagged) == nil && tagged["$ssdb"] == "undefined"
}

// keyCommands are get, set and del: the short forms of 'db call'.
func keyCommands() []*cobra.Command {
	call := func(cmd *cobra.Command, t engine.Target, method string, args []any, show func(result string) error) error {
		raw, err := json.Marshal(args)
		if err != nil {
			return err
		}
		return withData(t, func(ctx context.Context, api dataAPI) error {
			res, err := api.CallUnscoped(ctx, &pb.CallUnscopedRequest{Method: method, ArgsJson: string(raw), Confirmed: true})
			if err != nil {
				return err
			}
			return show(res.GetResultJson())
		})
	}

	var getTarget, setTarget, delTarget engine.Target
	get := &cobra.Command{Use: "get <key>", Short: "Print a key's value (exit status 1 when it is missing)", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return call(cmd, getTarget, "get", []any{args[0]}, func(result string) error {
				if isMissing(result) {
					return fmt.Errorf("there is no key %q", args[0])
				}
				var text string
				if json.Unmarshal([]byte(result), &text) == nil {
					return printPlain(cmd.OutOrStdout(), result)
				}
				return printResult(cmd.OutOrStdout(), result)
			})
		}}
	engineFlags(get, &getTarget)

	var ttl time.Duration
	var asJSON bool
	set := &cobra.Command{Use: "set <key> <value>", Short: "Store a value (text, or any JSON with --json)", Args: cobra.ExactArgs(2),
		RunE: func(cmd *cobra.Command, args []string) error {
			var value any = args[1]
			if asJSON {
				if !json.Valid([]byte(args[1])) {
					return errors.New("--json: the value is not valid JSON")
				}
				value = json.RawMessage(args[1])
			}
			callArgs := []any{args[0], value}
			if cmd.Flags().Changed("ttl") {
				if ttl < time.Millisecond {
					return errors.New("--ttl must be at least 1ms, such as 30s, 10m or 24h")
				}
				callArgs = append(callArgs, map[string]any{"ttl": ttl.Milliseconds()})
			}
			return call(cmd, setTarget, "set", callArgs, func(string) error {
				_, err := fmt.Fprintln(cmd.OutOrStdout(), "OK")
				return err
			})
		}}
	engineFlags(set, &setTarget)
	set.Flags().DurationVar(&ttl, "ttl", 0, "delete the key after this time, such as 30s, 10m or 24h")
	set.Flags().BoolVar(&asJSON, "json", false, "the value is JSON: a number, true, an object, ...")

	var yes bool
	del := &cobra.Command{Use: "del <key>...", Short: "Delete keys (needs --yes)", Args: cobra.MinimumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if !yes {
				return errors.New("del removes data; add --yes to confirm")
			}
			return call(cmd, delTarget, "mdelete", []any{args}, func(result string) error {
				return printPlain(cmd.OutOrStdout(), result)
			})
		}}
	engineFlags(del, &delTarget)
	del.Flags().BoolVar(&yes, "yes", false, "confirm")
	return []*cobra.Command{get, set, del}
}
