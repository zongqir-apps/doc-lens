package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"
)

func resolveConfigPath(flagPath string) string {
	// If user explicitly specified non-default flag, honor it
	if flagPath != "config.yaml" {
		return flagPath
	}
	// Check environment variable
	if env := os.Getenv("DOCLENS_CONFIG"); env != "" {
		return env
	}
	// If local config.yaml exists, use it
	if _, err := os.Stat("config.yaml"); err == nil {
		return "config.yaml"
	}
	// If running in container with /data mounted
	if _, err := os.Stat("/data"); err == nil {
		return "/data/config.yaml"
	}
	return "config.yaml"
}

func main() {
	cfgPath := flag.String("config", "config.yaml", "path to yaml config file")
	flag.Parse()

	actualCfgPath := resolveConfigPath(*cfgPath)

	cfg, err := LoadConfig(actualCfgPath)
	if err != nil {
		log.Fatalf("Fatal: failed to load config: %v", err)
	}
	SetTrustedProxies(cfg.TrustedProxies)

	rm := NewRepoManager(cfg.Repositories)
	tts := NewTTSManagerWithLimit(cfg.StateDir, cfg.AudioCacheMaxMB)
	lq := NewListenQueueManager(cfg.StateDir, rm, tts)
	sm := NewShareManager(cfg.StateDir)

	_ = os.MkdirAll(cfg.StateDir, 0755)
	logWriter, err := newRotatingLogWriter(filepath.Join(cfg.StateDir, "access.log"), maxAccessLogBytes)
	if err == nil {
		log.SetOutput(io.MultiWriter(os.Stderr, logWriter))
		defer logWriter.Close()
	}

	app := &App{
		cfg:     cfg,
		rm:      rm,
		tts:     tts,
		lq:      lq,
		sm:      sm,
		cfgPath: actualCfgPath,
	}

	server := &http.Server{
		Addr:              fmt.Sprintf("%s:%d", cfg.Host, cfg.Port),
		Handler:           app.routes(),
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      300 * time.Second,
		IdleTimeout:       180 * time.Second,
	}

	log.Printf("[doc-lens] Server starting on http://%s:%d", cfg.Host, cfg.Port)
	log.Printf("[doc-lens] Mounted %d repositories. StateDir: %s", len(cfg.Repositories), cfg.StateDir)
	if cfg.Auth.InitialPass != "" {
		log.Printf("[doc-lens] Initial password is '%s' (please change in config.yaml)", cfg.Auth.InitialPass)
	}

	sigCtx, stopSig := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSig()

	errCh := make(chan error, 1)
	go func() {
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
		close(errCh)
	}()

	stopBackground := func() {
		sm.Close()
		limiter.Stop()
		sharePassLimiter.Stop()
		globalLoginLimiter.Stop()
		globalAPILimiter.Stop()
		globalShareTTSLimiter.Stop()
	}

	select {
	case err := <-errCh:
		if err != nil {
			stopBackground()
			log.Fatalf("Server stopped: %v", err)
		}
	case <-sigCtx.Done():
		log.Printf("[doc-lens] Shutdown signal received, draining connections...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			log.Printf("[doc-lens] Graceful shutdown warning: %v", err)
		}
		stopBackground()
		log.Printf("[doc-lens] Server exited cleanly.")
	}
}
