// Command ssdiskdb is the SSDiskDB 1.0 CLI.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/manojgowdain/ssdiskdb/cli/internal/version"
	"github.com/manojgowdain/ssdiskdb/cli/service"
	"github.com/spf13/cobra"
)

func main() {
	if err := run(os.Stdout); err != nil {
		var exit exitCode
		if errors.As(err, &exit) {
			os.Exit(int(exit))
		}
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// run writes the program's output to w.
func run(w io.Writer) error {
	root := &cobra.Command{Use: "ssdiskdb", Short: "Persistent Storage. Intelligent Caching.", SilenceUsage: true, SilenceErrors: true}
	root.SetOut(w)
	root.SetErr(w)
	root.SetArgs(os.Args[1:])
	root.Version = version.Version
	root.SetVersionTemplate("ssdiskdb {{.Version}}\n")
	// An unknown command is an error with the 0.x message, not cobra's own.
	root.Args = cobra.ArbitraryArgs
	root.RunE = func(cmd *cobra.Command, args []string) error {
		if len(args) == 0 {
			return cmd.Help()
		}
		msg := fmt.Sprintf("Unknown command: %s", args[0])
		if s := cmd.SuggestionsFor(args[0]); len(s) > 0 {
			msg += fmt.Sprintf(" (did you mean %s?)", strings.Join(s, ", "))
		}
		_, _ = fmt.Fprintf(cmd.ErrOrStderr(), "%s\nRun 'ssdiskdb --help' to see the commands.\n", msg)
		return exitCode(1)
	}
	root.AddCommand(&cobra.Command{Use: "version", Short: "Print versions", RunE: func(cmd *cobra.Command, _ []string) error {
		_, err := fmt.Fprintf(cmd.OutOrStdout(), "ssdiskdb %s\nserver %s\ndashboard %s\n", version.Version, version.Version, version.Version)
		return err
	}})
	config := &cobra.Command{Use: "config", Short: "Read or update configuration"}
	var configPath string
	config.PersistentFlags().StringVar(&configPath, "path", defaultConfigPath(), "configuration file")
	config.AddCommand(&cobra.Command{Use: "get", Short: "Print the configuration file", RunE: func(cmd *cobra.Command, _ []string) error {
		return runConfig(cmd.OutOrStdout(), []string{"--path", configPath, "get"})
	}})
	config.AddCommand(&cobra.Command{Use: "set key=value", Short: "Write a setting to the configuration file", Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		return runConfig(cmd.OutOrStdout(), []string{"--path", configPath, "set", args[0]})
	}})
	root.AddCommand(config)
	root.AddCommand(lifecycleCommands(w)...)
	root.AddCommand(serviceCommand(w))
	root.AddCommand(dbCommand(), ttlCommand("ttl"), ttlCommand("expire"), ttlCommand("persist"))
	root.AddCommand(maintenanceCommands()...)
	root.AddCommand(backupCommands()...)
	root.AddCommand(backupsCommand())
	root.AddCommand(accountCommands()...)
	root.AddCommand(migrateCommand())
	root.AddCommand(selfCommand(w))
	root.AddCommand(contextCommand())
	root.AddCommand(keyCommands()...)
	root.AddCommand(setupCommand(), doctorCommand(), dashboardCommand())
	root.PersistentFlags().String("context", "", "the saved server to use, see 'ssdiskdb context' (or SSDISKDB_CONTEXT)")
	root.PersistentPreRunE = chooseContext
	return root.Execute()
}

func serviceCommand(w io.Writer) *cobra.Command {
	command := &cobra.Command{Use: "service", Short: "Run SSDiskDB in the background and after reboots"}
	shorts := map[string]string{
		"install":   "Install the engine and dashboard as system services and start them",
		"uninstall": "Stop and remove the services (data is kept)",
		"start":     "Start the services",
		"stop":      "Stop the services",
		"status":    "Show whether the services are running",
		"logs":      "Show the services' recent logs",
	}
	command.AddCommand(&cobra.Command{Use: "url", Short: "Print the addresses to connect to", Args: cobra.NoArgs, RunE: func(*cobra.Command, []string) error {
		return printServiceURLs(w)
	}})
	for _, action := range []string{"install", "uninstall", "start", "stop", "status", "logs"} {
		var from string
		sub := &cobra.Command{Use: action, Short: shorts[action], Args: cobra.NoArgs, RunE: func(cmd *cobra.Command, _ []string) error {
			return service.Run(cmd.Context(), w, action, from)
		}}
		if action == "install" {
			sub.Flags().StringVar(&from, "from", "", "copy this data folder (of SSDiskDB 0.5, stopped) to a new service before it starts")
		}
		command.AddCommand(sub)
	}
	command.AddCommand(&cobra.Command{Use: "supervise <service-home>", Hidden: true, Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error {
		return service.Supervise(cmd.Context(), args[0])
	}})
	return command
}

// printServiceURLs prints where the dashboard, the REST API, SDK clients and
// Redis clients connect (ports from the SSDISKDB_* variables, as the service uses them).
func printServiceURLs(w io.Writer) error {
	port := func(env string, def int) int {
		if v, err := strconv.Atoi(os.Getenv(env)); err == nil && v > 0 {
			return v
		}
		return def
	}
	_, err := fmt.Fprintf(w, "Dashboard: http://127.0.0.1:%d\nREST API:  http://127.0.0.1:%d/v1\nClients:   ssdiskdb://<api-key>@127.0.0.1:%d/<server-id>\n",
		port("SSDISKDB_DASHBOARD_PORT", 8970), port("SSDISKDB_PORT", 8971), port("SSDISKDB_GRPC_PORT", 8972))
	if err == nil {
		if resp := port("SSDISKDB_RESP_PORT", 0); resp > 0 {
			_, err = fmt.Fprintf(w, "Redis:     redis://127.0.0.1:%d\n", resp)
		} else if redis := service.RedisURL(); redis != "" {
			// From the installed service's config file, with its password.
			_, err = fmt.Fprintf(w, "Redis:     %s\n", redis)
		}
	}
	if err == nil {
		_, err = fmt.Fprintln(w, "Create a server id and its API key with: ssdiskdb server add <server-id>")
	}
	return err
}

func runConfig(w io.Writer, args []string) error {
	fs := flag.NewFlagSet("config", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	path := fs.String("path", defaultConfigPath(), "configuration file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() == 0 || fs.Arg(0) == "get" {
		data, err := os.ReadFile(*path)
		if os.IsNotExist(err) {
			_, err = fmt.Fprintln(w, "{}")
			return err
		}
		if err != nil {
			return err
		}
		_, err = w.Write(data)
		return err
	}
	if fs.Arg(0) != "set" || fs.NArg() < 2 {
		return fmt.Errorf("usage: ssdiskdb config [--path file] get|set <key=value>")
	}
	if err := os.MkdirAll(filepath.Dir(*path), 0700); err != nil {
		return err
	}
	return os.WriteFile(*path, []byte(fs.Arg(1)+"\n"), 0600)
}

func defaultConfigPath() string {
	if d, err := os.UserConfigDir(); err == nil {
		return filepath.Join(d, "ssdiskdb", "config.toml")
	}
	return filepath.Join(".", ".ssdiskdb", "config.toml")
}
