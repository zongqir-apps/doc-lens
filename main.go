package main

import (
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed web/*
var embeddedWeb embed.FS

type App struct {
	cfg     *Config
	rm      *RepoManager
	tm      *TaskManager
	tts     *TTSManager
	lq      *ListenQueueManager
	sm      *ShareManager
	cfgPath string
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

const maxAccessLogBytes = 10 * 1024 * 1024 // 10MB 自动轮转

type rotatingLogWriter struct {
	mu       sync.Mutex
	path     string
	maxBytes int64
	file     *os.File
	size     int64
}

func newRotatingLogWriter(path string, maxBytes int64) (*rotatingLogWriter, error) {
	w := &rotatingLogWriter{path: path, maxBytes: maxBytes}
	if err := w.openOrRotateLocked(); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *rotatingLogWriter) openOrRotateLocked() error {
	if info, err := os.Stat(w.path); err == nil && info.Size() >= w.maxBytes {
		_ = os.Rename(w.path, w.path+".1")
	}
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	var sz int64
	if info, err := f.Stat(); err == nil {
		sz = info.Size()
	}
	w.file = f
	w.size = sz
	return nil
}

func (w *rotatingLogWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file == nil {
		return 0, os.ErrClosed
	}
	if w.size+int64(len(p)) > w.maxBytes {
		_ = w.file.Close()
		_ = os.Rename(w.path, w.path+".1")
		if err := w.openOrRotateLocked(); err != nil {
			return 0, err
		}
	}
	n, err := w.file.Write(p)
	w.size += int64(n)
	return n, err
}

func (w *rotatingLogWriter) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.file != nil {
		err := w.file.Close()
		w.file = nil
		return err
	}
	return nil
}

var indexAssetVersionRe = regexp.MustCompile(`(href|src)="(\/(?:css\/style\.css|js\/app\.js|js\/i18n\.js|favicon\.svg|favicon\.ico|manifest\.webmanifest))(?:\?v=[^"]*)?"`)

func computeAppBuildVersion(webFS fs.FS) string {
	h := sha256.New()
	files := []string{
		"index.html",
		"css/style.css",
		"js/app.js",
		"js/i18n.js",
		"sw.js",
		"manifest.webmanifest",
	}
	for _, name := range files {
		if data, err := fs.ReadFile(webFS, name); err == nil {
			_, _ = h.Write([]byte(name))
			_, _ = h.Write([]byte{0})
			_, _ = h.Write(data)
		}
	}
	// 混入当前可执行文件体积与编译修改时间：无论仅改 Go 后端还是前端重编译，都能被客户端秒级感知，且纯重启不误报
	if exePath, err := os.Executable(); err == nil {
		if info, err := os.Stat(exePath); err == nil {
			_, _ = fmt.Fprintf(h, "|bin:%d:%d", info.Size(), info.ModTime().Unix())
		}
	}
	return hex.EncodeToString(h.Sum(nil)[:6])
}

func buildVersionedIndexHTML(webFS fs.FS) ([]byte, string, error) {
	raw, err := fs.ReadFile(webFS, "index.html")
	if err != nil {
		return nil, "", err
	}
	appVersion := computeAppBuildVersion(webFS)
	hashes := make(map[string]string)
	for _, asset := range []string{"/css/style.css", "/js/app.js", "/js/i18n.js", "/favicon.svg", "/favicon.ico", "/manifest.webmanifest"} {
		data, err := fs.ReadFile(webFS, strings.TrimPrefix(asset, "/"))
		if err != nil {
			continue
		}
		sum := sha256.Sum256(data)
		hashes[asset] = hex.EncodeToString(sum[:4])
	}
	out := indexAssetVersionRe.ReplaceAllFunc(raw, func(match []byte) []byte {
		sub := indexAssetVersionRe.FindSubmatch(match)
		if len(sub) != 3 {
			return match
		}
		attr := string(sub[1])
		assetPath := string(sub[2])
		if h, ok := hashes[assetPath]; ok {
			return []byte(fmt.Sprintf(`%s="%s?v=%s"`, attr, assetPath, h))
		}
		return match
	})
	out = []byte(strings.ReplaceAll(string(out), "__DOCLENS_VERSION__", appVersion))
	return out, appVersion, nil
}

func buildVersionedServiceWorker(webFS fs.FS, appVersion string) ([]byte, error) {
	raw, err := fs.ReadFile(webFS, "sw.js")
	if err != nil {
		return nil, err
	}
	return []byte(strings.ReplaceAll(string(raw), "__DOCLENS_VERSION__", appVersion)), nil
}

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
	tm := NewTaskManager(cfg, rm, tts)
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
		tm:      tm,
		tts:     tts,
		lq:      lq,
		sm:      sm,
		cfgPath: actualCfgPath,
	}

	server := &http.Server{
		Addr:         fmt.Sprintf("%s:%d", cfg.Host, cfg.Port),
		Handler:      app.routes(),
		ReadTimeout:  60 * time.Second,
		WriteTimeout: 300 * time.Second,
		IdleTimeout:  180 * time.Second,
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

	select {
	case err := <-errCh:
		if err != nil {
			sm.Close()
			log.Fatalf("Server stopped: %v", err)
		}
	case <-sigCtx.Done():
		log.Printf("[doc-lens] Shutdown signal received, draining connections...")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			log.Printf("[doc-lens] Graceful shutdown warning: %v", err)
		}
		sm.Close()
		log.Printf("[doc-lens] Server exited cleanly.")
	}
}

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()

	// 1. 认证相关 API
	mux.HandleFunc("/api/auth/login", a.handleLogin)
	mux.HandleFunc("/api/auth/logout", a.handleLogout)
	mux.HandleFunc("/api/auth/me", a.handleAuthMe)

	// 2. 仓库与文件树 API (需要认证)
	mux.HandleFunc("/api/repos", a.requireAuth(a.handleRepos))
	mux.HandleFunc("/api/tree", a.requireAuth(a.handleTree))
	mux.HandleFunc("/api/recent", a.requireAuth(a.handleRecent))
	mux.HandleFunc("/api/content", a.requireAuth(a.handleContent))
	mux.HandleFunc("/api/search", a.requireAuth(a.handleSearch))
	mux.HandleFunc("/api/doc/history", a.requireAuth(a.handleDocHistory))
	mux.HandleFunc("/api/doc/diff", a.requireAuth(a.handleDocIncrementalDiff))

	// 3. AI 异步任务 API (需要认证)
	mux.HandleFunc("/api/tasks", a.requireAuth(a.handleTasks))
	mux.HandleFunc("/api/tasks/", a.requireAuth(a.handleTaskDetail))

	// 3.5 语音朗读 TTS API (需要认证)
	mux.HandleFunc("/api/audio/voices", a.requireAuth(a.handleAudioVoices))
	mux.HandleFunc("/api/audio/generate", a.requireAuth(a.handleAudioGenerate))
	mux.HandleFunc("/api/audio", a.requireAuth(a.handleAudio))
	mux.HandleFunc("/api/audio.mp3", a.requireAuth(a.handleAudio))
	mux.HandleFunc("/api/listen-queue", a.requireAuth(a.handleListenQueue))
	mux.HandleFunc("/api/listen-progress", a.requireAuth(a.handleListenProgress))

	// 3.6 单篇文档只读分享 API (管理需认证，访客读取免认证)
	mux.HandleFunc("/api/shares", a.requireAuth(a.handleShares))
	mux.HandleFunc("/api/shares/", a.requireAuth(a.handleShareItem))
	mux.HandleFunc("/api/share/content", a.handleShareContent)
	mux.HandleFunc("/api/share/audio.mp3", a.handleShareAudio)
	mux.HandleFunc("/api/share/raw", a.handleShareRaw)

	// 3.7 矢量图表引擎 API (D2 毫秒级内存渲染，支持免登预览)
	mux.HandleFunc("/api/diagram/d2", a.handleDiagramD2)

	// 4. 原始文件直读 (供 HTML 沙箱 Iframe 读取，需要认证)
	mux.HandleFunc("/raw/", a.requireAuth(a.handleRaw))

	// 5. 静态资源与前端 SPA 路由
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		log.Fatalf("Failed to extract embedded web assets: %v", err)
	}
	indexHTMLBytes, appVersion, err := buildVersionedIndexHTML(webFS)
	if err != nil {
		log.Fatalf("Failed to load embedded index.html: %v", err)
	}
	swBytes, _ := buildVersionedServiceWorker(webFS, appVersion)
	_ = mime.AddExtensionType(".svg", "image/svg+xml")
	_ = mime.AddExtensionType(".ico", "image/x-icon")
	_ = mime.AddExtensionType(".woff2", "font/woff2")
	_ = mime.AddExtensionType(".woff", "font/woff")
	_ = mime.AddExtensionType(".webmanifest", "application/manifest+json; charset=utf-8")
	fileServer := http.FileServer(http.FS(webFS))

	// 5.1 PWA 服务端版本指纹探针（供前端切回前台时秒级感知服务端更新）
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		writeJSON(w, http.StatusOK, map[string]string{
			"version": appVersion,
		})
	})

	// 5.2 Service Worker 根路径分发（动态注入版本指纹 + 强制禁止浏览器与 CDN 缓存）
	mux.HandleFunc("/sw.js", func(w http.ResponseWriter, r *http.Request) {
		if len(swBytes) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
		w.Header().Set("Service-Worker-Allowed", "/")
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		_, _ = w.Write(swBytes)
	})

	setStaticCacheHeaders := func(w http.ResponseWriter, r *http.Request, path string) {
		if strings.HasSuffix(path, ".woff2") || strings.HasSuffix(path, ".woff") || strings.Contains(path, "mermaid.min.js") || strings.Contains(path, "markdown-it.min.js") || strings.Contains(path, "prism.min.") || strings.Contains(path, "markmap.min.js") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if strings.HasSuffix(path, "/app.js") || strings.HasSuffix(path, "/style.css") || strings.HasSuffix(path, "/i18n.js") || strings.HasSuffix(path, ".webmanifest") {
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
			w.Header().Set("Pragma", "no-cache")
			w.Header().Set("Expires", "0")
			w.Header().Set("CDN-Cache-Control", "no-store")
			w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		} else if strings.HasPrefix(path, "/icons/") || r.URL.RawQuery != "" {
			w.Header().Set("Cache-Control", "public, max-age=604800")
		} else {
			w.Header().Set("Cache-Control", "public, max-age=3600, must-revalidate")
		}
	}

	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		path := r.URL.Path

		// 如果是明确的静态资源（包含扩展名如 .js, .css, .svg, .png, .ico, .woff2, .webmanifest）
		if strings.HasPrefix(path, "/js/") || strings.HasPrefix(path, "/css/") || strings.HasPrefix(path, "/fonts/") || strings.HasPrefix(path, "/icons/") || strings.HasPrefix(path, "/assets/") || strings.HasSuffix(path, ".ico") || strings.HasSuffix(path, ".svg") || strings.HasSuffix(path, ".png") || strings.HasSuffix(path, ".woff2") || strings.HasSuffix(path, ".woff") || strings.HasSuffix(path, ".webmanifest") {
			setStaticCacheHeaders(w, r, path)
			fileServer.ServeHTTP(w, r)
			return
		}

		// 检查静态文件是否存在
		cleanPath := strings.TrimPrefix(path, "/")
		if cleanPath != "" && cleanPath != "index.html" {
			if f, err := webFS.Open(cleanPath); err == nil {
				f.Close()
				setStaticCacheHeaders(w, r, path)
				fileServer.ServeHTTP(w, r)
				return
			}
		}

		// 其余所有路由（例如 /files/os/career/xxx.md 或 /）全部返回带自动版本哈希的 index.html
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		w.Header().Set("Pragma", "no-cache")
		w.Header().Set("Expires", "0")
		w.Header().Set("CDN-Cache-Control", "no-store")
		w.Header().Set("Cloudflare-CDN-Cache-Control", "no-store, no-cache, max-age=0, must-revalidate")
		_, _ = w.Write(indexHTMLBytes)
	})

	return a.loggerMiddleware(a.gzipMiddleware(a.corsAndSecurityMiddleware(a.apiRateLimitMiddleware(mux))))
}

type statusLoggingResponseWriter struct {
	http.ResponseWriter
	statusCode int
}

func (s *statusLoggingResponseWriter) WriteHeader(code int) {
	s.statusCode = code
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusLoggingResponseWriter) Write(b []byte) (int, error) {
	if s.statusCode == 0 {
		s.statusCode = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

func (a *App) loggerMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusLoggingResponseWriter{ResponseWriter: w, statusCode: http.StatusOK}
		next.ServeHTTP(sw, r)
		duration := time.Since(start)
		log.Printf("[REQ] %d %s %s from %s took %v", sw.statusCode, r.Method, r.URL.RequestURI(), r.RemoteAddr, duration)
	})
}

var gzipWriterPool = sync.Pool{
	New: func() any {
		return gzip.NewWriter(io.Discard)
	},
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	compressed  bool
	statusCode  int
}

func (w *gzipResponseWriter) WriteHeader(code int) {
	if w.wroteHeader {
		return
	}
	w.statusCode = code
	// 延迟真正写出响应头到首次 Write 或 Close，避免空响应体（如 405/204/304）误带 Content-Encoding: gzip
	if code == http.StatusNotModified || code == http.StatusNoContent {
		w.wroteHeader = true
		w.Header().Del("Content-Encoding")
		w.ResponseWriter.WriteHeader(code)
	}
}

func (w *gzipResponseWriter) Write(b []byte) (int, error) {
	if w.statusCode == http.StatusNotModified || w.statusCode == http.StatusNoContent {
		return 0, nil
	}
	if !w.wroteHeader {
		w.wroteHeader = true
		if w.statusCode == 0 {
			w.statusCode = http.StatusOK
		}
		if len(b) > 0 && w.Header().Get("Content-Encoding") == "" {
			w.Header().Del("Content-Length")
			w.Header().Set("Content-Encoding", "gzip")
			w.compressed = true
			gz := gzipWriterPool.Get().(*gzip.Writer)
			gz.Reset(w.ResponseWriter)
			w.gz = gz
		}
		w.ResponseWriter.WriteHeader(w.statusCode)
	}
	if w.compressed && w.gz != nil {
		return w.gz.Write(b)
	}
	return w.ResponseWriter.Write(b)
}

func (w *gzipResponseWriter) Flush() {
	if w.gz != nil {
		_ = w.gz.Flush()
	}
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *gzipResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (w *gzipResponseWriter) Close() error {
	if !w.wroteHeader && w.statusCode != 0 {
		w.wroteHeader = true
		w.Header().Del("Content-Encoding")
		w.ResponseWriter.WriteHeader(w.statusCode)
	}
	if w.gz != nil {
		err := w.gz.Close()
		w.gz.Reset(io.Discard)
		gzipWriterPool.Put(w.gz)
		w.gz = nil
		return err
	}
	return nil
}

func (a *App) gzipMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 音频流、/raw/ 直读与大媒体文件跳过 gzip，避免 Range 协商冲突与无谓压缩开销
		if strings.HasPrefix(r.URL.Path, "/api/audio") || strings.HasPrefix(r.URL.Path, "/api/share/raw") || strings.HasPrefix(r.URL.Path, "/raw/") || r.URL.Path == "/api/share/audio.mp3" {
			next.ServeHTTP(w, r)
			return
		}
		ext := strings.ToLower(filepath.Ext(r.URL.Path))
		if ext == ".woff2" || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".gif" || ext == ".ico" || ext == ".webp" || ext == ".mp3" || ext == ".wav" {
			next.ServeHTTP(w, r)
			return
		}

		// 凡支持内容协商的端点必须始终附带 Vary: Accept-Encoding，防止 CDN 混淆压缩与明文缓存
		w.Header().Add("Vary", "Accept-Encoding")
		if r.Method == http.MethodHead || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}
		gzw := &gzipResponseWriter{ResponseWriter: w}
		defer gzw.Close()
		next.ServeHTTP(gzw, r)
	})
}

func (a *App) apiRateLimitMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 仅针对 /api/ 应用分 IP 令牌桶限流保护（每秒 2 个，突发 40 个，即 120 req/min）
		if strings.HasPrefix(r.URL.Path, "/api/") {
			ip := GetClientIP(r)
			if !globalAPILimiter.Allow(ip, 2.0, 40.0) {
				w.Header().Set("Retry-After", "5")
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusTooManyRequests)
				_, _ = w.Write([]byte(`{"error":"too many requests, please slow down"}`))
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *App) corsAndSecurityMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("X-XSS-Protection", "1; mode=block")
		next.ServeHTTP(w, r)
	})
}

func (a *App) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !IsAuthenticated(r, a.cfg.Auth.SessionSecret) {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		next(w, r)
	}
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	ip := GetClientIP(r)

	// 全局登录请求限流（防止分布式请求耗尽 NAS CPU）
	if !globalLoginLimiter.Allow("global_login", 10.0, 20.0) {
		http.Error(w, `{"error":"system busy, please try again later"}`, http.StatusTooManyRequests)
		return
	}

	// 单 IP 高频探测限制（30秒内最多10次）
	if !limiter.AllowAttempt(ip) {
		http.Error(w, `{"error":"too many attempts, please slow down"}`, http.StatusTooManyRequests)
		return
	}

	// 密码错误锁定限制（15分钟输错5次锁定）
	if !limiter.Allow(ip) {
		http.Error(w, `{"error":"too many attempts, locked for 15 minutes"}`, http.StatusTooManyRequests)
		return
	}

	// 安全加固：限制请求体最大 1KB，防止巨型 Body OOM
	r.Body = http.MaxBytesReader(w, r.Body, 1024)

	var req struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, `{"error":"invalid json request"}`, http.StatusBadRequest)
		return
	}

	if !VerifyPassword(a.cfg.Auth.PasswordHash, req.Password) {
		limiter.RecordFail(ip)
		http.Error(w, `{"error":"invalid password"}`, http.StatusUnauthorized)
		return
	}

	limiter.Reset(ip)
	token, err := CreateSessionToken(a.cfg.Auth.SessionSecret, a.cfg.Auth.SessionDays)
	if err != nil {
		http.Error(w, `{"error":"failed to generate session"}`, http.StatusInternalServerError)
		return
	}

	SetAuthCookie(w, r, token, a.cfg.Auth.SessionDays)
	resp := map[string]any{
		"success": true,
		"token":   token,
		"expires": a.cfg.Auth.SessionDays,
	}
	if len(a.cfg.ShareChannels) > 0 {
		resp["share_channels"] = a.cfg.ShareChannels
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	ClearAuthCookie(w, r)
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]bool{"success": true})
}

func (a *App) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	authed := IsAuthenticated(r, a.cfg.Auth.SessionSecret)
	aiEnabled := false
	if a.cfg.AI.Enabled != nil {
		aiEnabled = *a.cfg.AI.Enabled
	}
	resp := map[string]any{
		"authenticated": authed,
		"ai_enabled":    aiEnabled,
	}
	if authed && len(a.cfg.ShareChannels) > 0 {
		resp["share_channels"] = a.cfg.ShareChannels
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleRepos(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=300, stale-while-revalidate=3600")
	_ = json.NewEncoder(w).Encode(a.cfg.Repositories)
}

func (a *App) handleTree(w http.ResponseWriter, r *http.Request) {
	repoID := r.URL.Query().Get("repo")
	if repoID == "" && len(a.cfg.Repositories) > 0 {
		repoID = a.cfg.Repositories[0].ID
	}
	refresh := r.URL.Query().Get("refresh") == "true"

	cached, err := a.rm.GetCachedTree(repoID, refresh)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "repository not found")
		return
	}

	w.Header().Set("ETag", cached.ETag)
	if refresh {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else {
		w.Header().Set("Cache-Control", "private, max-age=120, stale-while-revalidate=600")
	}

	// 304 条件协商快速返回，0 毫秒零字节穿透
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, cached.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(cached.JSONBytes)
}

func (a *App) handleRecent(w http.ResponseWriter, r *http.Request) {
	repoID := r.URL.Query().Get("repo")
	if repoID == "" && len(a.cfg.Repositories) > 0 {
		repoID = a.cfg.Repositories[0].ID
	}
	limit := 10
	if lStr := r.URL.Query().Get("limit"); lStr != "" {
		if l, err := strconv.Atoi(lStr); err == nil && l > 0 && l <= 50 {
			limit = l
		}
	}

	recentFiles, err := a.rm.GetRecentFiles(repoID, limit)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "failed to load recent files")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=60, stale-while-revalidate=300")
	_ = json.NewEncoder(w).Encode(recentFiles)
}

func (a *App) handleContent(w http.ResponseWriter, r *http.Request) {
	queryPath := r.URL.Query().Get("path")
	repoID := r.URL.Query().Get("repo")

	var repo *RepoConfig
	var relPath string
	var err error

	if repoID != "" {
		repo, err = a.rm.GetRepoByID(repoID)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repository not found")
			return
		}
		relPath = queryPath
	} else {
		// 根据 URL 路径智能匹配仓库
		repo, relPath, err = a.rm.FindRepoByRoute(queryPath)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repository not found")
			return
		}
	}

	cachedDoc, err := a.rm.GetCachedFile(repo, relPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "document not found")
		return
	}

	w.Header().Set("ETag", cachedDoc.ETag)
	w.Header().Set("Cache-Control", "private, max-age=180, stale-while-revalidate=1800")

	// 304 条件协商快速返回
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, cachedDoc.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(cachedDoc.JSONBytes)
}

func (a *App) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode([]SearchResultItem{})
		return
	}

	repoID := r.URL.Query().Get("repo")
	mode := r.URL.Query().Get("mode")
	if mode != "content" {
		mode = "title"
	}

	limit := 35
	if lStr := r.URL.Query().Get("limit"); lStr != "" {
		if l, err := strconv.Atoi(lStr); err == nil && l > 0 && l <= 100 {
			limit = l
		}
	}

	results, err := a.rm.Search(repoID, q, mode, limit)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "search failed")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-cache")
	_ = json.NewEncoder(w).Encode(results)
}

var allowedRawExtensions = map[string]bool{
	".html":     true,
	".htm":      true,
	".md":       true,
	".markdown": true,
	".mdown":    true,
	".txt":      true,
	".json":     true,
	".css":      true,
	".js":       true,
	".svg":      true,
	".png":      true,
	".jpg":      true,
	".jpeg":     true,
	".gif":      true,
	".webp":     true,
	".ico":      true,
}

func (a *App) handleRaw(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimPrefix(r.URL.Path, "/raw")
	repo, relPath, err := a.rm.FindRepoByRoute(rawPath)
	if err != nil {
		http.Error(w, "repository not found", http.StatusNotFound)
		return
	}

	absPath, err := a.rm.SafeResolve(repo, relPath)
	if err != nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	if _, sErr := os.Stat(absPath); sErr != nil {
		dedupRel := deduplicatePathSegments(relPath)
		if dedupRel != relPath {
			if dAbs, dErr := a.rm.SafeResolve(repo, dedupRel); dErr == nil {
				if _, sdErr := os.Stat(dAbs); sdErr == nil {
					absPath = dAbs
				}
			}
		}
	}

	ext := strings.ToLower(filepath.Ext(absPath))
	if !allowedRawExtensions[ext] {
		http.Error(w, "forbidden file extension", http.StatusForbidden)
		return
	}

	// 针对 HTML 与 SVG 实施沙箱化 CSP 与防嗅探，杜绝同源 XSS 攻击
	if ext == ".html" || ext == ".htm" {
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob: https:;")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	} else if ext == ".svg" {
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:;")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}

	http.ServeFile(w, r, absPath)
}

func (a *App) handleTasks(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		limit := 20
		if lStr := r.URL.Query().Get("limit"); lStr != "" {
			if l, err := strconv.Atoi(lStr); err == nil && l > 0 {
				limit = l
			}
		}
		tasks := a.tm.ListTasks(limit)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(tasks)
		return
	}

	if r.Method == http.MethodPost {
		if a.cfg.AI.Enabled != nil && !*a.cfg.AI.Enabled {
			http.Error(w, `{"error":"AI 协作功能在当前服务中未开启 (ai.enabled: false)。如需开启，请在 config.yaml 中配置 ai.enabled: true 及 runner_cmd，或启动时添加环境变量 DOCLENS_AI_ENABLED=true。详细规范请参阅 docs/AI_RUNNER_SPEC.md"}`, http.StatusForbidden)
			return
		}

		// 安全加固：限制请求体最大 32KB，防止巨型 Prompt OOM 同时支持 5000 汉字 UTF-8
		r.Body = http.MaxBytesReader(w, r.Body, 32*1024)

		var req struct {
			Type       string `json:"type"` // "draft" | "explain"
			RepoID     string `json:"repo_id"`
			TargetFile string `json:"target_file"` // 相对路径，如 "2026-10-25-新研究.md"
			Prompt     string `json:"prompt"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, `{"error":"invalid json request"}`, http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(req.Prompt) == "" {
			http.Error(w, `{"error":"prompt cannot be empty"}`, http.StatusBadRequest)
			return
		}
		if len([]rune(req.Prompt)) > 5000 {
			http.Error(w, `{"error":"prompt too long (max 5000 chars)"}`, http.StatusBadRequest)
			return
		}
		if req.Type == "" {
			req.Type = "draft"
		}
		if req.RepoID == "" && len(a.cfg.Repositories) > 0 {
			req.RepoID = a.cfg.Repositories[0].ID
		}

		task, err := a.tm.SubmitTask(req.Type, req.RepoID, req.TargetFile, req.Prompt)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, err.Error())
			return
		}

		writeJSON(w, http.StatusOK, task)
		return
	}

	writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
}

func (a *App) handleTaskDetail(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/api/tasks/")
	parts := strings.Split(path, "/")
	taskID := parts[0]

	if len(parts) > 1 && parts[1] == "logs" {
		tailBytes := int64(50000) // 默认读取最后 50KB 日志
		if tStr := r.URL.Query().Get("tail"); tStr != "" {
			if t, err := strconv.ParseInt(tStr, 10, 64); err == nil && t > 0 {
				tailBytes = t
			}
		}
		if tailBytes > 512*1024 {
			tailBytes = 512 * 1024 // 安全硬上限 512KB
		}
		logContent, err := a.tm.ReadTaskLog(taskID, tailBytes)
		if err != nil {
			writeJSONError(w, http.StatusNotFound, "task log not found")
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = w.Write([]byte(logContent))
		return
	}

	if len(parts) > 1 && parts[1] == "retry" {
		if r.Method != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		newTask, err := a.tm.RetryTask(taskID)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, newTask)
		return
	}

	if len(parts) > 1 && parts[1] == "cancel" {
		if r.Method != http.MethodPost {
			writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if err := a.tm.CancelTask(taskID); err != nil {
			writeJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"success": true})
		return
	}

	task := a.tm.GetTask(taskID)
	if task == nil {
		writeJSONError(w, http.StatusNotFound, "task not found")
		return
	}

	writeJSON(w, http.StatusOK, task)
}

func (a *App) handleAudioVoices(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	_ = json.NewEncoder(w).Encode(AvailableVoices)
}

func cleanDocRelPath(repo *RepoConfig, rawPath string) string {
	p := strings.TrimSpace(rawPath)
	prefix := "/" + strings.Trim(repo.RoutePrefix, "/") + "/"
	norm := "/" + strings.TrimLeft(p, "/")
	if strings.HasPrefix(norm, prefix) {
		p = strings.TrimPrefix(norm, prefix)
	}
	p = strings.Trim(p, "/\\")
	return filepath.ToSlash(filepath.Clean(filepath.FromSlash(p)))
}

type AudioGenReq struct {
	RepoID string `json:"repo"`
	Path   string `json:"path"`
	Voice  string `json:"voice"`
}

func (a *App) handleAudioGenerate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
	var req AudioGenReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid json body")
		return
	}

	repo, err := a.rm.GetRepoByID(req.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "repo not found")
		return
	}

	cleanPath := cleanDocRelPath(repo, req.Path)
	cachedDoc, err := a.rm.GetCachedFile(repo, cleanPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()

	cacheFile, err := a.tts.Synthesize(ctx, req.RepoID, cleanPath, req.Voice, cachedDoc.ModTime, cachedDoc.Resp.Content)
	if err != nil {
		writeJSONError(w, http.StatusInternalServerError, "audio synthesis failed")
		return
	}

	fi, _ := os.Stat(cacheFile)
	var size int64
	if fi != nil {
		size = fi.Size()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": "ready",
		"size":   size,
		"voice":  req.Voice,
		"url":    fmt.Sprintf("/api/audio.mp3?repo=%s&path=%s&voice=%s", req.RepoID, cleanPath, req.Voice),
	})
}

func (a *App) handleAudio(w http.ResponseWriter, r *http.Request) {
	repoID := r.URL.Query().Get("repo")
	relPath := r.URL.Query().Get("path")
	voice := r.URL.Query().Get("voice")
	checkOnly := r.URL.Query().Get("check") == "true"

	if voice == "" {
		voice = "zh-CN-YunyangNeural"
	}

	repo, err := a.rm.GetRepoByID(repoID)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "repo not found")
		return
	}

	cleanPath := cleanDocRelPath(repo, relPath)
	cachedDoc, err := a.rm.GetCachedFile(repo, cleanPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}

	cacheFile := a.tts.getAudioCachePath(repoID, cleanPath, voice, cachedDoc.ModTime)
	fi, err := os.Stat(cacheFile)
	cached := err == nil && fi.Size() > 1024

	if checkOnly {
		var sz int64
		if cached {
			sz = fi.Size()
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"cached": cached,
			"size":   sz,
			"voice":  voice,
			"url":    fmt.Sprintf("/api/audio.mp3?repo=%s&path=%s&voice=%s", repoID, cleanPath, voice),
		})
		return
	}

	if !cached {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		cacheFile, err = a.tts.Synthesize(ctx, repoID, cleanPath, voice, cachedDoc.ModTime, cachedDoc.Resp.Content)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "audio synthesis failed")
			return
		}
	}

	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeFile(w, r, cacheFile)
}

func (a *App) handleShares(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		repo := r.URL.Query().Get("repo")
		path := r.URL.Query().Get("path")
		if repo != "" && path != "" {
			share := a.sm.GetDocShare(repo, path)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"share": share})
			return
		}
		shares := a.sm.ListShares(repo, path)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(shares)
		return
	}

	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req struct {
			RepoID     string `json:"repo_id"`
			RelPath    string `json:"rel_path"`
			DocTitle   string `json:"doc_title"`
			ExpireDays int    `json:"expire_days"`
			Passcode   string `json:"passcode"`
			Type       string `json:"type"` // "doc" (默认) 或 "folder" (专栏目录)
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json")
			return
		}
		if req.RepoID == "" || req.RelPath == "" {
			writeJSONError(w, http.StatusBadRequest, "repo_id and rel_path are required")
			return
		}

		repo, err := a.rm.GetRepoByID(req.RepoID)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repo not found")
			return
		}
		cleanRel := cleanDocRelPath(repo, req.RelPath)
		targetType := req.Type
		if targetType == "" {
			targetType = "doc"
		}

		if targetType == "folder" {
			absPath, err := a.rm.SafeResolve(repo, cleanRel)
			if err != nil {
				writeJSONError(w, http.StatusNotFound, "directory not found")
				return
			}
			info, err := os.Stat(absPath)
			if err != nil || !info.IsDir() {
				writeJSONError(w, http.StatusBadRequest, "target is not a directory")
				return
			}
		} else {
			if _, err := a.rm.GetCachedFile(repo, cleanRel); err != nil {
				writeJSONError(w, http.StatusNotFound, "target doc not found")
				return
			}
		}

		docTitle := req.DocTitle
		if docTitle == "" {
			docTitle = filepath.Base(cleanRel)
		}

		item, err := a.sm.CreateShare(req.RepoID, cleanRel, docTitle, req.ExpireDays, req.Passcode, targetType)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to create share")
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"share":    item,
			"url":      "/s/" + item.ID,
			"share_id": item.ID,
		})
		return
	}

	if r.Method == http.MethodPut {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req struct {
			ShareID    string  `json:"share_id"`
			ExpireDays *int    `json:"expire_days"`
			Passcode   *string `json:"passcode"`
			Disabled   *bool   `json:"disabled"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json")
			return
		}
		if req.ShareID == "" {
			writeJSONError(w, http.StatusBadRequest, "share_id is required")
			return
		}
		item, err := a.sm.UpdateShare(req.ShareID, req.ExpireDays, req.Passcode, req.Disabled)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "failed to update share")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"share":    item,
			"url":      "/s/" + item.ID,
			"share_id": item.ID,
		})
		return
	}

	writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
}

func (a *App) handleShareItem(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/shares/")
	id = strings.TrimSpace(id)
	if id == "" {
		writeJSONError(w, http.StatusBadRequest, "missing share id")
		return
	}

	if err := a.sm.DeleteShare(id); err != nil {
		if errors.Is(err, ErrShareNotFound) {
			writeJSONError(w, http.StatusNotFound, "share not found")
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "failed to delete share")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{"success": true})
}

type SharedFolderNode struct {
	Name     string              `json:"name"`
	SubPath  string              `json:"subpath"`
	IsDir    bool                `json:"is_dir"`
	Ext      string              `json:"ext,omitempty"`
	Children []*SharedFolderNode `json:"children,omitempty"`
}

func findTreeNodeByRel(root *TreeNode, targetRel string) *TreeNode {
	if root == nil {
		return nil
	}
	cleanTarget := filepath.ToSlash(filepath.Clean(targetRel))
	cleanTarget = strings.Trim(cleanTarget, "/")
	cleanRoot := filepath.ToSlash(filepath.Clean(root.Path))
	cleanRoot = strings.Trim(cleanRoot, "/")
	if cleanRoot == cleanTarget {
		return root
	}
	for _, child := range root.Children {
		if found := findTreeNodeByRel(child, cleanTarget); found != nil {
			return found
		}
	}
	return nil
}

func buildSharedFolderTree(node *TreeNode, baseRel string) *SharedFolderNode {
	if node == nil {
		return nil
	}
	cleanBase := filepath.ToSlash(filepath.Clean(baseRel))
	cleanBase = strings.Trim(cleanBase, "/")

	cleanNodePath := filepath.ToSlash(filepath.Clean(node.Path))
	cleanNodePath = strings.Trim(cleanNodePath, "/")

	subpath := cleanNodePath
	if cleanBase != "" {
		subpath = strings.TrimPrefix(subpath, cleanBase)
		subpath = strings.Trim(subpath, "/")
	}

	sNode := &SharedFolderNode{
		Name:    node.Name,
		SubPath: subpath,
		IsDir:   node.IsDir,
		Ext:     node.Ext,
	}
	for _, c := range node.Children {
		sNode.Children = append(sNode.Children, buildSharedFolderTree(c, baseRel))
	}
	return sNode
}

func findFirstFileSubpath(node *SharedFolderNode) string {
	if node == nil {
		return ""
	}
	if !node.IsDir && node.SubPath != "" {
		return node.SubPath
	}
	for _, c := range node.Children {
		if f := findFirstFileSubpath(c); f != "" {
			return f
		}
	}
	return ""
}

// 分享附件后缀白名单：绝不放行 .md/.markdown/.txt/.json 等文档源码，彻底杜绝单篇分享读取同目录/全库隐私文档
var allowedShareMediaExtensions = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".gif":  true,
	".webp": true,
	".ico":  true,
	".svg":  true,
}

var allowedShareWebExtensions = map[string]bool{
	".html": true,
	".htm":  true,
	".css":  true,
	".js":   true,
}

func isAllowedShareRawExt(item *ShareItem, ext string) bool {
	if allowedShareMediaExtensions[ext] {
		return true
	}
	if allowedShareWebExtensions[ext] {
		if item.Type == "folder" {
			return true
		}
		docExt := strings.ToLower(filepath.Ext(item.RelPath))
		return docExt == ".html" || docExt == ".htm"
	}
	return false
}

// verifySharePasscode 统一校验分享提取码并实施单分享+IP 防爆破锁定与常量时间比对
func (a *App) verifySharePasscode(w http.ResponseWriter, r *http.Request, item *ShareItem, passcode string, detailedJSON bool) bool {
	if item.Passcode == "" {
		return true
	}
	limitKey := GetClientIP(r) + ":" + item.ID
	if !sharePassLimiter.Allow(limitKey) {
		w.Header().Set("Retry-After", "900")
		writeJSONError(w, http.StatusTooManyRequests, "too many passcode attempts, locked for 15 minutes")
		return false
	}
	if !ValidateSharePasscode(item.Passcode, passcode) {
		// 仅在访客实际提交了错误密码时计入失败次数（首次空白请求触发密码弹窗不计数）
		if strings.TrimSpace(passcode) != "" {
			sharePassLimiter.RecordFail(limitKey)
		}
		if detailedJSON {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":      "need_passcode",
				"title":      item.DocTitle,
				"created_at": item.CreatedAt,
				"has_pass":   true,
			})
		} else {
			writeJSONError(w, http.StatusUnauthorized, "invalid passcode")
		}
		return false
	}
	sharePassLimiter.Reset(limitKey)
	return true
}

func setShareCacheControl(w http.ResponseWriter, item *ShareItem, publicHeader string) {
	if item.Passcode != "" {
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Add("Vary", "X-DocLens-Passcode")
		return
	}
	w.Header().Set("Cache-Control", publicHeader)
}

func (a *App) handleShareContent(w http.ResponseWriter, r *http.Request) {
	shareID := r.URL.Query().Get("id")
	if shareID == "" {
		writeJSONError(w, http.StatusBadRequest, "missing share id")
		return
	}

	item, err := a.sm.GetShare(shareID)
	if err != nil {
		if errors.Is(err, ErrShareDisabled) {
			title := ""
			if item != nil {
				title = item.DocTitle
			}
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "disabled", "title": title})
			return
		}
		if errors.Is(err, ErrShareExpired) {
			writeJSON(w, http.StatusGone, map[string]any{"error": "expired"})
			return
		}
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}

	passcode := r.URL.Query().Get("passcode")
	if passcode == "" {
		passcode = r.Header.Get("X-DocLens-Passcode")
	}

	if !a.verifySharePasscode(w, r, item, passcode, true) {
		return
	}

	// 访客成功读取，递增阅读计数
	a.sm.IncrementViewCount(shareID)

	repo, err := a.rm.GetRepoByID(item.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "repo not found")
		return
	}

	// 专栏/目录分享模式
	if item.Type == "folder" {
		fullTree, err := a.rm.GetTree(item.RepoID, false)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to load tree")
			return
		}
		rawFolderNode := findTreeNodeByRel(fullTree, item.RelPath)
		if rawFolderNode == nil {
			writeJSONError(w, http.StatusNotFound, "shared folder not found")
			return
		}

		folderTree := buildSharedFolderTree(rawFolderNode, item.RelPath)
		folderTree.Name = item.DocTitle // 顶层根节点采用专栏标题

		rawSubpath := strings.TrimSpace(r.URL.Query().Get("subpath"))
		var requestedSubpath string
		if rawSubpath != "" && rawSubpath != "." && rawSubpath != "/" {
			requestedSubpath = filepath.ToSlash(filepath.Clean(filepath.FromSlash(rawSubpath)))
			requestedSubpath = strings.Trim(requestedSubpath, "/")
			if requestedSubpath == "." {
				requestedSubpath = ""
			}
		}

		// 安全防穿透：禁止以 .. 开头
		if strings.HasPrefix(requestedSubpath, "..") {
			writeJSONError(w, http.StatusForbidden, "forbidden path traversal")
			return
		}

		activeSubpath := requestedSubpath
		if activeSubpath == "" {
			// 自动查找 README.md / index.md，或第一篇可用文档
			candidates := []string{"README.md", "index.md", "readme.md", "Index.md"}
			for _, cand := range candidates {
				candRel := filepath.ToSlash(filepath.Clean(filepath.Join(item.RelPath, cand)))
				if _, err := a.rm.GetCachedFile(repo, candRel); err == nil {
					activeSubpath = cand
					break
				}
			}
			if activeSubpath == "" {
				activeSubpath = findFirstFileSubpath(folderTree)
			}
		}

		var cachedDoc *CachedDoc
		if activeSubpath != "" {
			targetRel := filepath.ToSlash(filepath.Clean(filepath.Join(item.RelPath, activeSubpath)))
			folderNorm := filepath.ToSlash(filepath.Clean(item.RelPath))
			if targetRel != folderNorm && !strings.HasPrefix(targetRel, folderNorm+"/") {
				writeJSONError(w, http.StatusForbidden, "forbidden path")
				return
			}
			doc, err := a.rm.GetCachedFile(repo, targetRel)
			if err != nil {
				writeJSONError(w, http.StatusNotFound, "file not found")
				return
			}
			cachedDoc = doc
		}

		resp := map[string]any{
			"id":           item.ID,
			"type":         "folder",
			"is_folder":    true,
			"title":        item.DocTitle,
			"folder_path":  item.RelPath,
			"repo_name":    repo.Name,
			"tree":         folderTree,
			"subpath":      activeSubpath,
			"created_at":   item.CreatedAt,
			"expires_at":   item.ExpiresAt,
			"view_count":   item.ViewCount,
			"has_passcode": item.Passcode != "",
		}
		if cachedDoc != nil {
			resp["doc_title"] = filepath.Base(activeSubpath)
			resp["path"] = cachedDoc.Resp.Path
			resp["rel_path"] = cachedDoc.Resp.RelPath
			resp["doc_type"] = cachedDoc.Resp.Type
			resp["content"] = cachedDoc.Resp.Content
			resp["size"] = cachedDoc.Resp.Size
			resp["lines"] = cachedDoc.Resp.Lines
			resp["mod_time"] = cachedDoc.Resp.ModTime
		} else {
			resp["doc_title"] = item.DocTitle
			resp["doc_type"] = "markdown"
			resp["content"] = "# " + item.DocTitle + "\n\n（该专栏暂无可用文档）"
			resp["size"] = 0
			resp["lines"] = 3
			resp["mod_time"] = item.CreatedAt.Unix()
		}

		setShareCacheControl(w, item, "public, max-age=60, stale-while-revalidate=300")
		writeJSON(w, http.StatusOK, resp)
		return
	}

	cachedDoc, err := a.rm.GetCachedFile(repo, item.RelPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}

	resp := map[string]any{
		"id":           item.ID,
		"type":         cachedDoc.Resp.Type,
		"is_folder":    false,
		"title":        item.DocTitle,
		"path":         cachedDoc.Resp.Path,
		"rel_path":     item.RelPath,
		"content":      cachedDoc.Resp.Content,
		"size":         cachedDoc.Resp.Size,
		"lines":        cachedDoc.Resp.Lines,
		"mod_time":     cachedDoc.Resp.ModTime,
		"repo_name":    repo.Name,
		"created_at":   item.CreatedAt,
		"expires_at":   item.ExpiresAt,
		"view_count":   item.ViewCount,
		"has_passcode": item.Passcode != "",
	}

	setShareCacheControl(w, item, "public, max-age=60, stale-while-revalidate=300")
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleShareAudio(w http.ResponseWriter, r *http.Request) {
	item, err := a.sm.GetShare(r.URL.Query().Get("id"))
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "share not found or expired")
		return
	}
	passcode := r.URL.Query().Get("passcode")
	if passcode == "" {
		passcode = r.Header.Get("X-DocLens-Passcode")
	}
	if !a.verifySharePasscode(w, r, item, passcode, false) {
		return
	}
	repo, err := a.rm.GetRepoByID(item.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "repo not found")
		return
	}
	relPath := item.RelPath
	if item.Type == "folder" {
		subpath := strings.Trim(r.URL.Query().Get("subpath"), "/")
		if subpath == "" {
			writeJSONError(w, http.StatusBadRequest, "missing chapter")
			return
		}
		relPath = filepath.ToSlash(filepath.Clean(filepath.Join(item.RelPath, subpath)))
		folder := filepath.ToSlash(filepath.Clean(item.RelPath))
		if !strings.HasPrefix(relPath, folder+"/") {
			writeJSONError(w, http.StatusForbidden, "chapter outside shared folder")
			return
		}
	}
	doc, err := a.rm.GetCachedFile(repo, relPath)
	if err != nil || doc.Resp.Type != "markdown" {
		writeJSONError(w, http.StatusNotFound, "shared article not found")
		return
	}
	voice := r.URL.Query().Get("voice")
	if voice == "" {
		voice = defaultListenVoice
	}
	validVoice := false
	for _, option := range AvailableVoices {
		if option.ID == voice {
			validVoice = true
			break
		}
	}
	if !validVoice {
		writeJSONError(w, http.StatusBadRequest, "invalid voice")
		return
	}
	cacheFile := a.tts.getAudioCachePath(item.RepoID, relPath, voice, doc.ModTime)
	if fi, sErr := os.Stat(cacheFile); sErr != nil || fi.Size() <= 1024 {
		// 对未命中缓存的免登音频合成限流，防止恶意刷盘/刷进程
		if !globalShareTTSLimiter.Allow(GetClientIP(r), 0.2, 3.0) {
			w.Header().Set("Retry-After", "10")
			writeJSONError(w, http.StatusTooManyRequests, "audio synthesis rate limit exceeded")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		cacheFile, err = a.tts.Synthesize(ctx, item.RepoID, relPath, voice, doc.ModTime, doc.Resp.Content)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "audio unavailable")
			return
		}
	}
	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeFile(w, r, cacheFile)
}

func isWithinSubtree(target, base string) bool {
	targetNorm := strings.Trim(filepath.ToSlash(filepath.Clean(target)), "/")
	baseNorm := strings.Trim(filepath.ToSlash(filepath.Clean(base)), "/")
	if targetNorm == "." || strings.HasPrefix(targetNorm, "..") {
		return false
	}
	if baseNorm == "" || baseNorm == "." {
		return !strings.HasPrefix(targetNorm, "..")
	}
	return targetNorm == baseNorm || strings.HasPrefix(targetNorm, baseNorm+"/")
}

func (a *App) handleShareRaw(w http.ResponseWriter, r *http.Request) {
	shareID := r.URL.Query().Get("id")
	file := r.URL.Query().Get("file")
	subpath := r.URL.Query().Get("subpath")
	passcode := r.URL.Query().Get("passcode")
	if passcode == "" {
		passcode = r.Header.Get("X-DocLens-Passcode")
	}

	if shareID == "" || file == "" {
		writeJSONError(w, http.StatusBadRequest, "missing parameters")
		return
	}

	item, err := a.sm.GetShare(shareID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "share not found or expired")
		return
	}

	if !a.verifySharePasscode(w, r, item, passcode, false) {
		return
	}

	repo, err := a.rm.GetRepoByID(item.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "repo not found")
		return
	}

	cleanFile := filepath.ToSlash(filepath.Clean(filepath.FromSlash(file)))
	cleanFile = strings.TrimPrefix(cleanFile, "/")
	if cleanFile == "" || cleanFile == "." {
		writeJSONError(w, http.StatusForbidden, "forbidden path")
		return
	}

	var absPath string
	if item.Type == "folder" {
		folderDir := filepath.ToSlash(filepath.Clean(item.RelPath))
		var targetRel string
		if subpath != "" {
			cleanSub := filepath.ToSlash(filepath.Clean(filepath.FromSlash(subpath)))
			if strings.HasPrefix(cleanSub, "..") {
				writeJSONError(w, http.StatusForbidden, "forbidden subpath")
				return
			}
			docSubDir := filepath.ToSlash(filepath.Dir(cleanSub))
			if docSubDir != "." && docSubDir != "/" {
				targetRel = filepath.ToSlash(filepath.Clean(filepath.Join(folderDir, docSubDir, cleanFile)))
			}
		}
		if targetRel == "" {
			targetRel = filepath.ToSlash(filepath.Clean(filepath.Join(folderDir, cleanFile)))
		}

		if !isWithinSubtree(targetRel, folderDir) {
			writeJSONError(w, http.StatusForbidden, "forbidden: path traversal outside shared folder")
			return
		}

		if resolved, err := a.rm.SafeResolve(repo, targetRel); err == nil {
			if st, sErr := os.Stat(resolved); sErr == nil && !st.IsDir() {
				absPath = resolved
			}
		}
		if absPath == "" && !strings.HasPrefix(cleanFile, "..") {
			// 回退检查：仅允许在 folderDir 内部查找，强制复查子树边界
			fbRel := filepath.ToSlash(filepath.Clean(filepath.Join(folderDir, cleanFile)))
			if isWithinSubtree(fbRel, folderDir) {
				if fbAbs, err := a.rm.SafeResolve(repo, fbRel); err == nil {
					if st, sErr := os.Stat(fbAbs); sErr == nil && !st.IsDir() {
						absPath = fbAbs
					}
				}
			}
		}
	} else {
		// 单篇文档分享：严格锁定在当前文档所在目录（docDir）内，绝不回退至整个仓库根目录
		if strings.HasPrefix(cleanFile, "..") {
			writeJSONError(w, http.StatusForbidden, "forbidden: path outside shared document scope")
			return
		}
		docDir := filepath.ToSlash(filepath.Clean(filepath.Dir(item.RelPath)))
		targetRel := filepath.ToSlash(filepath.Clean(filepath.Join(docDir, cleanFile)))
		if !isWithinSubtree(targetRel, docDir) {
			writeJSONError(w, http.StatusForbidden, "forbidden: path outside shared document scope")
			return
		}

		resolved, err := a.rm.SafeResolve(repo, targetRel)
		if err != nil {
			writeJSONError(w, http.StatusForbidden, "forbidden")
			return
		}
		if st, sErr := os.Stat(resolved); sErr == nil && !st.IsDir() {
			absPath = resolved
		}
	}

	if absPath == "" {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}

	ext := strings.ToLower(filepath.Ext(absPath))
	if !isAllowedShareRawExt(item, ext) {
		writeJSONError(w, http.StatusForbidden, "forbidden file extension")
		return
	}

	if ext == ".html" || ext == ".htm" {
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob: https:;")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	} else if ext == ".svg" {
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:;")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}

	setShareCacheControl(w, item, "public, max-age=3600")
	http.ServeFile(w, r, absPath)
}

type diagramD2Request struct {
	Code     string `json:"code"`
	Dark     bool   `json:"dark"`
	ShareID  string `json:"share_id,omitempty"`
	Passcode string `json:"passcode,omitempty"`
}

type diagramD2Response struct {
	Success bool   `json:"success"`
	SVG     string `json:"svg,omitempty"`
	Error   string `json:"error,omitempty"`
}

func (a *App) handleDiagramD2(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if r.Method != http.MethodPost {
		w.WriteHeader(http.StatusMethodNotAllowed)
		_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "method not allowed"})
		return
	}

	ip := GetClientIP(r)
	if !globalD2Limiter.Allow(ip, 1.0, 10.0) {
		w.Header().Set("Retry-After", "3")
		w.WriteHeader(http.StatusTooManyRequests)
		_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "too many diagram requests"})
		return
	}

	var req diagramD2Request
	r.Body = http.MaxBytesReader(w, r.Body, 64*1024)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "invalid json request"})
		return
	}

	// 访问门禁：要求已登录会话，或携带有效的活跃分享凭据（杜绝公网匿名 DDoS 锁死 D2 编译器）
	if a.cfg != nil && !IsAuthenticated(r, a.cfg.Auth.SessionSecret) {
		shareID := strings.TrimSpace(req.ShareID)
		if shareID == "" {
			shareID = strings.TrimSpace(r.Header.Get("X-DocLens-Share-ID"))
		}
		if shareID == "" || a.sm == nil {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "unauthorized"})
			return
		}
		item, err := a.sm.GetShare(shareID)
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "invalid share"})
			return
		}
		pass := req.Passcode
		if pass == "" {
			pass = r.Header.Get("X-DocLens-Passcode")
		}
		if !a.verifySharePasscode(w, r, item, pass, false) {
			return
		}
	}

	req.Code = strings.TrimSpace(req.Code)
	if req.Code == "" {
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "empty D2 diagram code"})
		return
	}

	engine, err := GetD2Engine()
	if err != nil {
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: "D2 engine init failed"})
		return
	}

	svg, err := engine.Render(r.Context(), req.Code, req.Dark)
	if err != nil {
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(diagramD2Response{Success: false, Error: err.Error()})
		return
	}

	_ = json.NewEncoder(w).Encode(diagramD2Response{Success: true, SVG: svg})
}
