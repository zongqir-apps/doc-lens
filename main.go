package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"
	_ "time/tzdata"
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

func resolveHealthcheckPort(args []string) int {
	fs := flag.NewFlagSet("healthcheck", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	portFlag := fs.Int("port", 0, "port to probe")
	cfgFlag := fs.String("config", "config.yaml", "path to yaml config file")
	_ = fs.Parse(args)
	if *portFlag > 0 {
		return *portFlag
	}
	if envPort := os.Getenv("DOCLENS_PORT"); envPort != "" {
		if p, err := strconv.Atoi(envPort); err == nil && p > 0 {
			return p
		}
	}
	cfgPath := resolveConfigPath(*cfgFlag)
	if cfgPort := readPortFromConfigFile(cfgPath); cfgPort > 0 {
		return cfgPort
	}
	return 18086
}

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "healthcheck":
			if err := runHealthcheckProbe(resolveHealthcheckPort(os.Args[2:])); err != nil {
				fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
				os.Exit(1)
			}
			return
		case "build-pages", "export-pages":
			if err := runBuildPagesCLI(os.Args[2:]); err != nil {
				fmt.Fprintf(os.Stderr, "build-pages failed: %v\n", err)
				os.Exit(1)
			}
			return
		case "version", "--version":
			fmt.Printf("doc-lens version=%s commit=%s date=%s\n", buildVersion, buildCommit, buildDate)
			return
		}
	}

	cfgPath := flag.String("config", "config.yaml", "path to yaml config file")
	dirOverride := flag.String("dir", "", "quick-mount a local markdown/code directory without editing config.yaml")
	portOverride := flag.Int("port", 0, "override HTTP listen port")
	flag.Parse()

	actualCfgPath := resolveConfigPath(*cfgPath)

	cfg, err := LoadConfig(actualCfgPath)
	if err != nil {
		if errors.Is(err, os.ErrPermission) {
			log.Fatalf("Fatal: failed to load config (%s): %v | %s", actualCfgPath, err, formatPermissionHint(actualCfgPath))
		}
		log.Fatalf("Fatal: failed to load config (%s): %v", actualCfgPath, err)
	}
	if err := ApplyCLIQuickOverrides(cfg, *dirOverride, *portOverride); err != nil {
		log.Fatalf("Fatal: %v", err)
	}
	SetTrustedProxies(cfg.TrustedProxies)

	_ = os.MkdirAll(cfg.StateDir, 0755)
	var logOut io.Writer = os.Stderr
	logWriter, err := newRotatingLogWriter(filepath.Join(cfg.StateDir, "access.log"), maxAccessLogBytes)
	if err == nil {
		logOut = io.MultiWriter(os.Stderr, logWriter)
		defer logWriter.Close()
	}
	log.SetOutput(logOut)
	setupStructuredLogger(cfg.LogFormat, cfg.LogLevel, logOut)

	sigCtx, stopSig := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stopSig()
	// 独立后台上下文：先排空在途 HTTP 请求，再取消后台任务，防止 SIGTERM 瞬间掐断正常请求
	bgCtx, bgCancel := context.WithCancel(context.Background())

	metrics := NewMetricsRegistry()
	sessions := NewSessionEpochStore(cfg.StateDir)
	rm := NewRepoManagerWithContext(bgCtx, cfg.Repositories)
	rm.StartWatcherAsync(cfg.Watch, metrics.RecordWatchEvent)
	tts := NewTTSManagerWithContext(bgCtx, cfg.StateDir, cfg.AudioCacheMaxMB, cfg.TTS)
	tts.onMetric = metrics.RecordTTS
	lq := NewListenQueueManagerWithContext(bgCtx, cfg.StateDir, rm, tts)
	sm := NewShareManager(cfg.StateDir)
	us := NewUserStateManagerWithDebounce(cfg.StateDir, 1500*time.Millisecond)
	am := NewAnnotationManager(cfg.StateDir)

	app := &App{
		cfg:      cfg,
		rm:       rm,
		tts:      tts,
		lq:       lq,
		sm:       sm,
		us:       us,
		am:       am,
		sessions: sessions,
		metrics:  metrics,
		cfgPath:  actualCfgPath,
	}

	listenAddr := net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	server := &http.Server{
		Addr:              listenAddr,
		Handler:           app.routes(),
		ReadHeaderTimeout: 15 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      300 * time.Second,
		IdleTimeout:       180 * time.Second,
	}

	slog.Info("doc-lens starting",
		"listen", "http://"+listenAddr,
		"version", buildVersion,
		"repos", len(cfg.Repositories),
		"watch_startup", "async",
		"state_dir", cfg.StateDir,
		"tts_provider", tts.ProviderName(),
		"tts_enabled", tts.IsAvailable(),
	)
	if cfg.Auth.UsingDefaultPass {
		slog.Warn("factory default password is active; set DOCLENS_INITIAL_PASSWORD or update password_hash in config.yaml")
	}
	if _, err := os.Stat("/.dockerenv"); err == nil && cfg.StateDir == "/data/state" && !isMountedPath("/data") {
		slog.Warn("container /data is not mounted on a persistent volume; shares, listen queue, and session secret will reset when container is recreated (mount -v ./data:/data)")
	}
	for _, repo := range cfg.Repositories {
		if _, err := os.ReadDir(repo.Path); err != nil {
			if errors.Is(err, os.ErrPermission) {
				slog.Warn("repository directory is not readable by current process",
					"repo", repo.ID, "path", repo.Path, "error", err, "hint", formatPermissionHint(repo.Path))
			} else {
				slog.Warn("repository directory is inaccessible",
					"repo", repo.ID, "path", repo.Path, "error", err)
			}
		}
	}

	errCh := make(chan error, 1)
	go func() {
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errCh <- err
		}
		close(errCh)
	}()

	stopBackground := func() {
		bgCancel()
		lq.Close()
		tts.Close()
		sm.Close()
		_ = us.Close()
		rm.Close()
		limiter.Stop()
		sharePassLimiter.Stop()
		shareAggregateLimiter.Stop()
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
		slog.Info("shutdown signal received, draining connections")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			slog.Warn("graceful shutdown warning", "error", err)
			_ = server.Close()
		}
		stopBackground()
		slog.Info("server exited cleanly")
	}
}
