// Command ssdiskdb-dashboard is the SSDiskDB 1.0 dashboard. It serves the
// web dashboard on port 8970 and talks to the engine's admin API.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/engine"
	"io"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"syscall"
	"time"

	"github.com/manojgowdain/ssdiskdb/dashboard/internal/config"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/server"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/store"
	"github.com/manojgowdain/ssdiskdb/dashboard/internal/version"
)

func main() {
	// Streaming RPCs still allocate protobuf and HTTP buffers. Keep the
	// dashboard's Go-managed memory budget modest; operators running heavier
	// concurrent workloads can override it with the standard GOMEMLIMIT.
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(32 << 20)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr, nil); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		fmt.Fprintln(os.Stderr, "ssdiskdb-dashboard:", err)
		os.Exit(1)
	}
}

// run starts the dashboard and blocks until ctx is cancelled. ready, when
// not nil, receives the listen address once the port is open (for tests,
// which use port 0).
func run(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer, ready chan<- string) error {
	cfg, err := config.Load(args, getenv, stderr)
	if err != nil {
		return err
	}
	if cfg.ShowVersion {
		_, err := fmt.Fprintf(stdout, "ssdiskdb-dashboard %s\n", version.Version)
		return err
	}

	log := slog.New(slog.NewTextHandler(stderr, nil))
	provider, err := server.StartTracing(ctx, getenv)
	if err != nil {
		return err
	}
	if provider != nil {
		defer func() {
			flushCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := provider.Shutdown(flushCtx); err != nil {
				log.Warn("trace exporter shutdown failed", "error", err)
			}
		}()
	}
	st, imported, err := store.OpenOrImport(ctx, cfg.DataDir, cfg.EngineConfigDB)
	if err != nil {
		return err
	}
	defer func() { _ = st.Close() }()
	if imported.Imported {
		log.Info("imported accounts from SSDiskDB 0.5", "source", imported.Source, "backup", imported.Backup,
			"admin", imported.Admin, "subaccounts", imported.Subaccounts, "connection", imported.Connection)
	}

	tokenFile := cfg.EngineTokenFile
	if tokenFile == "" {
		tokenFile = filepath.Join(filepath.Dir(cfg.EngineConfigDB), "admin.token")
	}
	admin, err := engine.Open(cfg.EngineAdminAddr, tokenFile)
	if err != nil {
		return err
	}
	defer func() { _ = admin.Close() }()
	ln, err := net.Listen("tcp", cfg.Addr())
	if err != nil {
		return err
	}
	scheme := "http"
	if cfg.SelfSigned {
		fingerprint, err := server.EnsureSelfSignedTLS(cfg.DataDir, time.Now())
		if err != nil {
			_ = ln.Close()
			return fmt.Errorf("make a certificate: %w", err)
		}
		if fingerprint != "" {
			log.Info("made a self-signed certificate; browsers warn until you trust it", "sha256", fingerprint)
		}
	}
	tlsCfg, err := server.LoadDashboardTLS(cfg.DataDir)
	if err != nil {
		_ = ln.Close()
		return err
	}
	if tlsCfg != nil {
		ln = tls.NewListener(ln, tlsCfg)
		scheme = "https"
	} else {
		if cfg.SelfSigned {
			_ = ln.Close()
			return errors.New("the tls folder in the data folder needs both cert.pem and key.pem")
		}
		if server.OpenWithoutTLS(cfg.Host) {
			log.Warn("the dashboard is open to the network without HTTPS: passwords can be read on the way. Start it with --tls-self-signed, upload a certificate, or put an HTTPS proxy in front", "host", cfg.Host)
		}
	}
	handler, err := server.NewHandler(ctx, st, stdout, admin)
	if err != nil {
		_ = ln.Close()
		return err
	}
	addr := ln.Addr().String()
	log.Info("ssdiskdb-dashboard listening", "version", version.Version, "url", scheme+"://"+addr, "data_dir", cfg.DataDir, "engine_admin", cfg.EngineAdminAddr)
	if ready != nil {
		ready <- addr
	}
	return server.Serve(ctx, ln, server.TraceHandler(handler, provider), cfg.ShutdownTimeout, log)
}
