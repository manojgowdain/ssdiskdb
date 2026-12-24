package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/manojgowdain/ssdiskdb/cli/internal/contexts"
	"github.com/spf13/cobra"
)

func dashboardCommand() *cobra.Command {
	var port, remotePort int
	var noBrowser bool
	cmd := &cobra.Command{Use: "dashboard", Short: "Open the dashboard in your browser, through SSH for a server elsewhere",
		Long: "Opens the dashboard of the current context. For a context made with --ssh it opens a tunnel\n" +
			"through your SSH login and keeps it open until you press Ctrl+C.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return openDashboard(cmd.OutOrStdout(), active, port, remotePort, !noBrowser)
		}}
	cmd.Flags().IntVar(&port, "port", 0, "port on this computer for the tunnel (default: 8970, or a free one)")
	cmd.Flags().IntVar(&remotePort, "dashboard-port", dashboardPort(), "the dashboard's own port")
	cmd.Flags().BoolVar(&noBrowser, "no-browser", false, "only print the address")
	return cmd
}

func openDashboard(w io.Writer, c contexts.Context, port, remotePort int, browser bool) error {
	target := net.JoinHostPort("127.0.0.1", strconv.Itoa(remotePort))
	if c.Docker != "" {
		command := onHost(c, "docker", "port", c.Docker, strconv.Itoa(remotePort)+"/tcp")
		docker := exec.Command(command[0], command[1:]...)
		docker.Stdin, docker.Stderr = os.Stdin, os.Stderr
		out, err := docker.Output()
		if err != nil {
			return fmt.Errorf("container %s does not publish the dashboard's port %d, or cannot be asked: %w\nadd \"127.0.0.1:%d:%d\" to the ports of its Compose file", c.Docker, remotePort, err, remotePort, remotePort)
		}
		if target, err = publishedAddress(string(out)); err != nil {
			return err
		}
	}
	if c.SSH == "" {
		address := "http://" + target
		if _, err := getHealth(address + "/healthz"); err != nil {
			return fmt.Errorf("the dashboard does not answer on %s: %w\nsee what is wrong with: ssdiskdb doctor", address, err)
		}
		if os.Getenv("SSH_CONNECTION") != "" {
			_, _ = fmt.Fprintf(w, "This is a server you reached over SSH. On your own computer run:\n  ssh -L 8970:%s <user>@<this server>\nand open http://127.0.0.1:8970\n", target)
			return nil
		}
		return show(w, address, browser)
	}

	if port == 0 {
		port = freePort(8970)
	}
	local := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	command := tunnel(c, local, target)
	ssh := exec.Command(command[0], command[1:]...)
	ssh.Stdin, ssh.Stdout, ssh.Stderr = os.Stdin, os.Stderr, os.Stderr
	if err := ssh.Start(); errors.Is(err, exec.ErrNotFound) {
		return errors.New("this needs the \"ssh\" program, which is not on PATH")
	} else if err != nil {
		return err
	}
	defer func() { _ = ssh.Process.Kill() }()
	closed := make(chan struct{})
	go func() { _ = ssh.Wait(); close(closed) }()

	// SSH may first ask for a password; once the tunnel listens, the dashboard must answer soon.
	var listening time.Time
	for {
		_, err := getHealth("http://" + local + "/healthz")
		if err == nil {
			break
		}
		if listening.IsZero() {
			if conn, dialErr := net.DialTimeout("tcp", local, time.Second); dialErr == nil {
				_ = conn.Close()
				listening = time.Now()
			}
		} else if time.Since(listening) > 10*time.Second {
			return fmt.Errorf("the tunnel is open, but no dashboard answers on %s of the server: %w\nsee what is wrong with: ssdiskdb doctor", target, err)
		}
		select {
		case <-closed:
			return errors.New("ssh ended before the tunnel was open")
		case <-time.After(200 * time.Millisecond):
		}
	}
	if err := show(w, "http://"+local, browser); err != nil {
		return err
	}
	_, _ = fmt.Fprintln(w, "The tunnel stays open until you press Ctrl+C.")
	<-closed
	return errors.New("the SSH connection was closed")
}

// onHost is a command on the context's machine, outside any container.
func onHost(c contexts.Context, args ...string) []string {
	if c.SSH == "" {
		return args
	}
	if c.Sudo {
		args = append([]string{"sudo", "-n"}, args...)
	}
	// Every word is a container name, a number or fixed: nothing needs quotes.
	return []string{"ssh", "-T", "--", c.SSH, strings.Join(args, " ")}
}

func tunnel(c contexts.Context, local, target string) []string {
	return []string{"ssh", "-N", "-o", "ExitOnForwardFailure=yes", "-L", local + ":" + target, "--", c.SSH}
}

// publishedAddress reads 'docker port': one "address:port" per line.
func publishedAddress(out string) (string, error) {
	for line := range strings.Lines(out) {
		host, port, err := net.SplitHostPort(strings.TrimSpace(line))
		if err == nil && net.ParseIP(host) != nil {
			return net.JoinHostPort(reachable(host), port), nil
		}
	}
	return "", fmt.Errorf("unexpected answer of 'docker port': %q", out)
}

// freePort is the wanted port when nothing uses it, else any free one.
func freePort(want int) int {
	for _, port := range []int{want, 0} {
		if l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port))); err == nil {
			defer func() { _ = l.Close() }()
			return l.Addr().(*net.TCPAddr).Port
		}
	}
	return want
}

func show(w io.Writer, address string, browser bool) error {
	_, err := fmt.Fprintf(w, "Dashboard: %s\n", address)
	if err != nil || !browser {
		return err
	}
	var command []string
	switch {
	case runtime.GOOS == "windows":
		command = []string{"rundll32", "url.dll,FileProtocolHandler", address}
	case runtime.GOOS == "darwin":
		command = []string{"open", address}
	case os.Getenv("DISPLAY") != "" || os.Getenv("WAYLAND_DISPLAY") != "":
		command = []string{"xdg-open", address}
	default:
		return nil // no screen
	}
	// The address is printed, so a missing browser is no error.
	_ = exec.Command(command[0], command[1:]...).Start()
	return nil
}
