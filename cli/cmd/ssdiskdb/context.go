package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
	"text/tabwriter"

	"github.com/manojgowdain/ssdiskdb/cli/internal/contexts"
	"github.com/manojgowdain/ssdiskdb/cli/internal/engine/pb"
	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
	"google.golang.org/grpc"

	ssdiskdb "github.com/manojgowdain/ssdiskdb-go"
)

// active is the server this command works with, chosen by chooseContext.
var active contexts.Context

// Commands about this computer, whatever the context is. 'service supervise' is
// what the background service itself runs.
var alwaysLocal = []string{"context", "version", "help", "completion", "__complete", "__completeNoDesc", "self", "start", "stop", "restart", "status", "service supervise"}

// Commands that work with an API key; all others need the admin API.
var withAPIKey = []string{"get", "set", "del", "ttl", "expire", "persist", "db call", "doctor"}

// Commands that read or write files, or read secrets from the environment, of
// the computer they are typed on. Over SSH they would silently use the server's.
var needsThisComputer = []string{"backup", "restore", "verify", "export", "import", "backups connect"}

// matches tells whether a command path is one of the names or below it.
func matches(path string, names []string) bool {
	return slices.ContainsFunc(names, func(name string) bool { return path == name || strings.HasPrefix(path, name+" ") })
}

// chooseContext runs before every command. The context is --context, else
// SSDISKDB_CONTEXT, else this computer when the command names an engine itself
// (--path, --admin, --token-file), else the current context. A command of a
// remote context runs there, and exitCode carries its status back.
func chooseContext(cmd *cobra.Command, args []string) error {
	active = contexts.Context{}
	path := strings.TrimPrefix(strings.TrimPrefix(cmd.CommandPath(), "ssdiskdb"), " ")
	if path == "" || matches(path, alwaysLocal) {
		return nil
	}
	name, _ := cmd.Flags().GetString("context")
	if name == "" {
		name = os.Getenv("SSDISKDB_CONTEXT")
	}
	explicit := name != ""
	if !explicit {
		for _, flag := range []string{"path", "admin", "token-file"} {
			if cmd.Flags().Changed(flag) {
				return nil
			}
		}
	}
	store, err := contexts.Load()
	if err != nil {
		return err
	}
	if !explicit {
		name = store.Current
	}
	if active, err = store.Get(name); err != nil {
		return err
	}
	if active.URL != "" && !matches(path, withAPIKey) {
		return fmt.Errorf("'ssdiskdb %s' needs the server itself, and context %q has only an API key: use a context made with --ssh or --docker", path, name)
	}
	if !active.Remote() || path == "dashboard" { // dashboard opens its own tunnel
		return nil
	}
	if cmd.Args != nil {
		// Cobra checks these after this hook: report a mistake before connecting.
		if err := cmd.Args(cmd, args); err != nil {
			return err
		}
	}
	if matches(path, needsThisComputer) {
		return fmt.Errorf("'ssdiskdb %s' works with files or keys of the computer it runs on, so it cannot run in context %q: log in to the server for it, or use 'ssdiskdb backups create'", path, name)
	}
	var fileFlag string
	cmd.Flags().Visit(func(f *pflag.Flag) {
		if strings.HasSuffix(f.Name, "-file") {
			fileFlag = f.Name
		}
	})
	if fileFlag != "" {
		return fmt.Errorf("--%s names a file of this computer, which context %q cannot read: log in to the server for it", fileFlag, name)
	}
	if !explicit {
		// Not on standard output: scripts read that.
		_, _ = fmt.Fprintf(os.Stderr, "[%s: %s]\n", name, active)
	}
	return runRemote(active.Command(withoutContextFlag(os.Args[1:])))
}

// withoutContextFlag removes --context, which only this computer knows.
func withoutContextFlag(args []string) []string {
	var out []string
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--":
			return append(out, args[i:]...)
		case args[i] == "--context":
			i++
		case !strings.HasPrefix(args[i], "--context="):
			out = append(out, args[i])
		}
	}
	return out
}

// runRemote runs a command with this program's input and output and always
// returns an exitCode or an error, so the local command does not run as well.
// Tests replace it.
var runRemote = func(command []string) error {
	remote := exec.Command(command[0], command[1:]...)
	remote.Stdin, remote.Stdout, remote.Stderr = os.Stdin, os.Stdout, os.Stderr
	err := remote.Run()
	var exit *exec.ExitError
	switch {
	case errors.Is(err, exec.ErrNotFound):
		return fmt.Errorf("this context needs the %q program, which is not on PATH", command[0])
	case errors.As(err, &exit):
		return exitCode(exit.ExitCode())
	case err != nil:
		return err
	}
	return exitCode(0)
}

// keyData runs data methods with an API key, through the Go client library.
type keyData struct{ client *ssdiskdb.Client }

// The methods the engine's catalog marks as needing confirmation; the test
// compares this list with engine/crates/ssdb-server/catalog.json.
var confirmed = []string{"del", "unlink", "rename", "mdelete", "batch", "hdel", "zdel", "zrem", "zremrangebyscore", "lpop", "rpop", "srem", "jsondel", "flush", "flushall"}

func (d keyData) Catalog(context.Context, *pb.Empty, ...grpc.CallOption) (*pb.CatalogResponse, error) {
	return nil, errors.New("the list of methods needs the server itself: use a context made with --ssh or --docker, or see https://ssdiskdb.manojgowda.in/docs/commands/")
}

func (d keyData) CallUnscoped(ctx context.Context, in *pb.CallUnscopedRequest, _ ...grpc.CallOption) (*pb.CallResult, error) {
	var args []any
	decoder := json.NewDecoder(strings.NewReader(in.GetArgsJson()))
	decoder.UseNumber() // large numbers stay as they were typed
	if err := decoder.Decode(&args); err != nil {
		return nil, err
	}
	raw, err := d.client.DoWire(ctx, in.GetMethod(), args)
	if err != nil {
		return nil, err
	}
	return &pb.CallResult{ResultJson: string(raw)}, nil
}

func contextCommand() *cobra.Command {
	parent := &cobra.Command{Use: "context", Short: "Choose the server that commands work with", Args: cobra.NoArgs,
		Long: "A context is a saved server.\n\n" +
			"  ssdiskdb context add shop ssdiskdb://<api-key>@db.example.com/shop   data commands, with an app's API key\n" +
			"  ssdiskdb context add prod --ssh deploy@203.0.113.10                  every command, through SSH\n" +
			"  ssdiskdb context add box --docker ssdiskdb                           every command, in a container\n\n" +
			"Commands go to the current context ('context use'), or to the one named by --context or SSDISKDB_CONTEXT.\n" +
			"The context \"local\" is the engine on this computer.",
		RunE: func(cmd *cobra.Command, _ []string) error { return cmd.Help() }}

	var c contexts.Context
	add := &cobra.Command{Use: "add <name> [connection-address]", Short: "Save a server ('-' reads the address from standard input)", Args: cobra.RangeArgs(1, 2),
		RunE: func(cmd *cobra.Command, args []string) error {
			if len(args) == 2 {
				c.URL = args[1]
			}
			if c.URL == "-" {
				line, err := bufio.NewReader(cmd.InOrStdin()).ReadString('\n')
				if err != nil && !errors.Is(err, io.EOF) {
					return err
				}
				c.URL = strings.TrimSpace(line)
			}
			return change(func(s *contexts.Store) error {
				if err := s.Add(args[0], c); err != nil {
					return err
				}
				note := fmt.Sprintf("; use it with 'ssdiskdb context use %s'", args[0])
				if s.Current == args[0] {
					note = " and used from now on"
				}
				_, err := fmt.Fprintf(cmd.OutOrStdout(), "Saved %s (%s)%s\n", args[0], c, note)
				return err
			})
		}}
	add.Flags().StringVar(&c.SSH, "ssh", "", "run commands on this machine: [user@]host, ssh://[user@]host:port, or a Host of ~/.ssh/config")
	add.Flags().StringVar(&c.Docker, "docker", "", "run commands in this container (with --ssh: on that machine)")
	add.Flags().BoolVar(&c.Sudo, "sudo", false, "with --ssh: run through sudo, which must not ask for a password")

	use := &cobra.Command{Use: "use <name>", Short: "Send commands to this server from now on", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return change(func(s *contexts.Store) error {
				c, err := s.Get(args[0])
				if err != nil {
					return err
				}
				s.Current = args[0]
				_, err = fmt.Fprintf(cmd.OutOrStdout(), "Commands now go to %s (%s)\n", args[0], c)
				return err
			})
		}}
	remove := &cobra.Command{Use: "remove <name>", Short: "Forget a server", Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return change(func(s *contexts.Store) error {
				if err := s.Remove(args[0]); err != nil {
					return err
				}
				_, err := fmt.Fprintf(cmd.OutOrStdout(), "Removed %s\n", args[0])
				return err
			})
		}}
	list := &cobra.Command{Use: "list", Short: "List the saved servers", Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
		store, err := contexts.Load()
		if err != nil {
			return err
		}
		table := tabwriter.NewWriter(cmd.OutOrStdout(), 0, 4, 2, ' ', 0)
		for _, name := range append([]string{contexts.Local}, store.Names()...) {
			mark := " "
			if name == store.Current || (name == contexts.Local && store.Current == "") {
				mark = "*"
			}
			_, _ = fmt.Fprintf(table, "%s %s\t%s\n", mark, name, store.Contexts[name])
		}
		return table.Flush()
	}}
	parent.AddCommand(add, use, list, remove)
	return parent
}

// change loads the contexts, runs fn and saves them when it succeeds.
func change(fn func(*contexts.Store) error) error {
	store, err := contexts.Load()
	if err != nil {
		return err
	}
	if err := fn(&store); err != nil {
		return err
	}
	return store.Save()
}
