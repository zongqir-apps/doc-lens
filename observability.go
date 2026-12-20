package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

var (
	buildVersion = "dev"
	buildCommit  = "unknown"
	buildDate    = "unknown"
)

var safeRequestIDRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

func parseLogLevel(raw string) slog.Level {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return slog.LevelDebug
	case "warn", "warning":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

func setupStructuredLogger(format, level string, out io.Writer) *slog.Logger {
	if out == nil {
		out = os.Stderr
	}
	opts := &slog.HandlerOptions{
		Level: parseLogLevel(level),
	}
	var handler slog.Handler
	if strings.EqualFold(strings.TrimSpace(format), "json") {
		handler = slog.NewJSONHandler(out, opts)
	} else {
		handler = slog.NewTextHandler(out, opts)
	}
	logger := slog.New(handler)
	slog.SetDefault(logger)
	return logger
}

func resolveRequestID(r *http.Request) string {
	if r != nil {
		if incoming := strings.TrimSpace(r.Header.Get("X-Request-ID")); safeRequestIDRe.MatchString(incoming) {
			return incoming
		}
	}
	return randomHex(8)
}

// MetricsRegistry 零外部依赖的并发安全 Prometheus 指标采集器
type MetricsRegistry struct {
	startedAt time.Time

	mu           sync.RWMutex
	httpRequests map[string]uint64
	ttsEvents    map[string]uint64
	watchEvents  map[string]uint64

	httpDurationNanos atomic.Int64
	httpTotalCount    atomic.Uint64
}

func NewMetricsRegistry() *MetricsRegistry {
	return &MetricsRegistry{
		startedAt:    time.Now(),
		httpRequests: make(map[string]uint64),
		ttsEvents:    make(map[string]uint64),
		watchEvents:  make(map[string]uint64),
	}
}

const (
	maxHTTPMetricSeries  = 512
	maxTTSMetricSeries   = 128
	maxWatchMetricSeries = 128
)

var knownAPIRouteLabels = map[string]struct{}{
	"/api/version":         {},
	"/api/metrics":         {},
	"/api/auth/login":      {},
	"/api/auth/logout":     {},
	"/api/auth/revoke-all": {},
	"/api/auth/me":         {},
	"/api/repos":           {},
	"/api/tree":            {},
	"/api/recent":          {},
	"/api/content":         {},
	"/api/content/batch":   {},
	"/api/search":          {},
	"/api/audio/voices":    {},
	"/api/audio/generate":  {},
	"/api/audio":           {},
	"/api/audio.mp3":       {},
	"/api/listen-queue":    {},
	"/api/listen-progress": {},
	"/api/user-state":         {},
	"/api/annotations":        {},
	"/api/annotations/relink": {},
	"/api/annotations/import": {},
	"/api/shares":             {},
	"/api/share/content":   {},
	"/api/share/audio.mp3": {},
	"/api/share/raw":       {},
}

func normalizeMethodLabel(method string) string {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch, http.MethodOptions:
		return method
	default:
		return "OTHER"
	}
}

// NormalizeRouteLabel 将动态与未知路径严格收敛为有限枚举的低基数监控标签，彻底杜绝高基数 URL 撑爆内存
func NormalizeRouteLabel(path string) string {
	switch {
	case path == "/healthz" || path == "/readyz" || path == "/sw.js":
		return path
	case strings.HasPrefix(path, "/api/shares/"):
		return "/api/shares/:id"
	case strings.HasPrefix(path, "/api/annotations/"):
		if _, ok := knownAPIRouteLabels[path]; ok {
			return path
		}
		return "/api/annotations/:id"
	case strings.HasPrefix(path, "/api/"):
		if _, ok := knownAPIRouteLabels[path]; ok {
			return path
		}
		return "/api/unknown"
	case strings.HasPrefix(path, "/raw/"):
		return "/raw/*"
	case strings.HasPrefix(path, "/s/") || strings.HasPrefix(path, "/share/"):
		return "/s/:id"
	case strings.HasPrefix(path, "/js/") || strings.HasPrefix(path, "/css/") || strings.HasPrefix(path, "/fonts/") || strings.HasPrefix(path, "/icons/") || strings.HasPrefix(path, "/assets/"):
		return "/static"
	default:
		return "/spa"
	}
}

func statusClass(code int) string {
	switch {
	case code >= 500:
		return "5xx"
	case code >= 400:
		return "4xx"
	case code >= 300:
		return "3xx"
	case code >= 200:
		return "2xx"
	default:
		return "other"
	}
}

func (m *MetricsRegistry) RecordHTTP(method, path string, status int, dur time.Duration) {
	if m == nil {
		return
	}
	normMethod := normalizeMethodLabel(method)
	route := NormalizeRouteLabel(path)
	key := normMethod + "|" + route + "|" + statusClass(status)
	m.mu.Lock()
	if _, exists := m.httpRequests[key]; exists || len(m.httpRequests) < maxHTTPMetricSeries {
		m.httpRequests[key]++
	} else {
		m.httpRequests["OTHER|/api/overflow|other"]++
	}
	m.mu.Unlock()
	m.httpTotalCount.Add(1)
	m.httpDurationNanos.Add(dur.Nanoseconds())
}

func (m *MetricsRegistry) RecordTTS(provider, result string) {
	if m == nil {
		return
	}
	if provider == "" {
		provider = "unknown"
	}
	if result == "" {
		result = "unknown"
	}
	key := provider + "|" + result
	m.mu.Lock()
	if _, exists := m.ttsEvents[key]; exists || len(m.ttsEvents) < maxTTSMetricSeries {
		m.ttsEvents[key]++
	} else {
		m.ttsEvents["other|overflow"]++
	}
	m.mu.Unlock()
}

func (m *MetricsRegistry) RecordWatchEvent(repoID, reason string) {
	if m == nil {
		return
	}
	if repoID == "" {
		repoID = "unknown"
	}
	if reason == "" {
		reason = "change"
	}
	key := repoID + "|" + reason
	m.mu.Lock()
	if _, exists := m.watchEvents[key]; exists || len(m.watchEvents) < maxWatchMetricSeries {
		m.watchEvents[key]++
	} else {
		m.watchEvents["other|overflow"]++
	}
	m.mu.Unlock()
}

func escapePromLabel(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `"`, `\"`)
	s = strings.ReplaceAll(s, "\n", `\n`)
	return s
}

func (m *MetricsRegistry) RenderPrometheus(w io.Writer, app *App) {
	if m == nil {
		return
	}
	var buf bytes.Buffer
	uptime := time.Since(m.startedAt).Seconds()
	fmt.Fprintf(&buf, "# HELP doclens_build_info DocLens build metadata.\n")
	fmt.Fprintf(&buf, "# TYPE doclens_build_info gauge\n")
	fmt.Fprintf(&buf, "doclens_build_info{version=\"%s\",commit=\"%s\",go_version=\"%s\"} 1\n",
		escapePromLabel(buildVersion), escapePromLabel(buildCommit), escapePromLabel(runtime.Version()))

	fmt.Fprintf(&buf, "# HELP doclens_uptime_seconds Process uptime in seconds.\n")
	fmt.Fprintf(&buf, "# TYPE doclens_uptime_seconds gauge\n")
	fmt.Fprintf(&buf, "doclens_uptime_seconds %.3f\n", uptime)

	fmt.Fprintf(&buf, "# HELP doclens_http_requests_total Total HTTP requests partitioned by method, route, and status class.\n")
	fmt.Fprintf(&buf, "# TYPE doclens_http_requests_total counter\n")
	m.mu.RLock()
	httpKeys := make([]string, 0, len(m.httpRequests))
	for k := range m.httpRequests {
		httpKeys = append(httpKeys, k)
	}
	sort.Strings(httpKeys)
	httpSnap := make(map[string]uint64, len(httpKeys))
	for _, k := range httpKeys {
		httpSnap[k] = m.httpRequests[k]
	}
	ttsKeys := make([]string, 0, len(m.ttsEvents))
	for k := range m.ttsEvents {
		ttsKeys = append(ttsKeys, k)
	}
	sort.Strings(ttsKeys)
	ttsSnap := make(map[string]uint64, len(ttsKeys))
	for _, k := range ttsKeys {
		ttsSnap[k] = m.ttsEvents[k]
	}
	watchKeys := make([]string, 0, len(m.watchEvents))
	for k := range m.watchEvents {
		watchKeys = append(watchKeys, k)
	}
	sort.Strings(watchKeys)
	watchSnap := make(map[string]uint64, len(watchKeys))
	for _, k := range watchKeys {
		watchSnap[k] = m.watchEvents[k]
	}
	m.mu.RUnlock()

	for _, k := range httpKeys {
		parts := strings.SplitN(k, "|", 3)
		if len(parts) == 3 {
			fmt.Fprintf(&buf, "doclens_http_requests_total{method=\"%s\",route=\"%s\",status_class=\"%s\"} %d\n",
				escapePromLabel(parts[0]), escapePromLabel(parts[1]), escapePromLabel(parts[2]), httpSnap[k])
		}
	}

	fmt.Fprintf(&buf, "# HELP doclens_http_request_duration_seconds_sum Total HTTP request duration in seconds.\n")
	fmt.Fprintf(&buf, "# TYPE doclens_http_request_duration_seconds_sum counter\n")
	fmt.Fprintf(&buf, "doclens_http_request_duration_seconds_sum %.6f\n", float64(m.httpDurationNanos.Load())/1e9)
	fmt.Fprintf(&buf, "# HELP doclens_http_request_duration_seconds_count Total timed HTTP requests.\n")
	fmt.Fprintf(&buf, "# TYPE doclens_http_request_duration_seconds_count counter\n")
	fmt.Fprintf(&buf, "doclens_http_request_duration_seconds_count %d\n", m.httpTotalCount.Load())

	if app != nil && app.rm != nil {
		docEntries, docBytes, treeRepos := app.rm.CacheStats()
		fmt.Fprintf(&buf, "# HELP doclens_doc_cache_entries Number of cached documents in LRU memory cache.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_doc_cache_entries gauge\n")
		fmt.Fprintf(&buf, "doclens_doc_cache_entries %d\n", docEntries)
		fmt.Fprintf(&buf, "# HELP doclens_doc_cache_bytes Total bytes used by in-memory document cache.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_doc_cache_bytes gauge\n")
		fmt.Fprintf(&buf, "doclens_doc_cache_bytes %d\n", docBytes)
		fmt.Fprintf(&buf, "# HELP doclens_tree_cache_repos Number of repositories currently cached in tree cache.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_tree_cache_repos gauge\n")
		fmt.Fprintf(&buf, "doclens_tree_cache_repos %d\n", treeRepos)

		activeWatches, modes := app.rm.WatcherStats()
		fmt.Fprintf(&buf, "# HELP doclens_watcher_watches_active Active fsnotify directory watch descriptors held by DocLens.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_watcher_watches_active gauge\n")
		fmt.Fprintf(&buf, "doclens_watcher_watches_active %d\n", activeWatches)
		if len(modes) > 0 {
			fmt.Fprintf(&buf, "# HELP doclens_repo_sync_mode Active synchronization mode per repository (fsnotify or swr).\n")
			fmt.Fprintf(&buf, "# TYPE doclens_repo_sync_mode gauge\n")
			repoIDs := make([]string, 0, len(modes))
			for id := range modes {
				repoIDs = append(repoIDs, id)
			}
			sort.Strings(repoIDs)
			for _, id := range repoIDs {
				fmt.Fprintf(&buf, "doclens_repo_sync_mode{repo=\"%s\",mode=\"%s\"} 1\n",
					escapePromLabel(id), escapePromLabel(modes[id]))
			}
		}
	}

	if app != nil && app.sm != nil {
		active, disabled, expired := app.sm.Stats()
		fmt.Fprintf(&buf, "# HELP doclens_shares_total Number of share links by state.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_shares_total gauge\n")
		fmt.Fprintf(&buf, "doclens_shares_total{state=\"active\"} %d\n", active)
		fmt.Fprintf(&buf, "doclens_shares_total{state=\"disabled\"} %d\n", disabled)
		fmt.Fprintf(&buf, "doclens_shares_total{state=\"expired\"} %d\n", expired)
	}

	if len(ttsKeys) > 0 {
		fmt.Fprintf(&buf, "# HELP doclens_tts_syntheses_total Total TTS synthesis operations by provider and outcome.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_tts_syntheses_total counter\n")
		for _, k := range ttsKeys {
			parts := strings.SplitN(k, "|", 2)
			if len(parts) == 2 {
				fmt.Fprintf(&buf, "doclens_tts_syntheses_total{provider=\"%s\",result=\"%s\"} %d\n",
					escapePromLabel(parts[0]), escapePromLabel(parts[1]), ttsSnap[k])
			}
		}
	}

	if len(watchKeys) > 0 {
		fmt.Fprintf(&buf, "# HELP doclens_watcher_events_total Total debounced filesystem events scheduled per repository.\n")
		fmt.Fprintf(&buf, "# TYPE doclens_watcher_events_total counter\n")
		for _, k := range watchKeys {
			parts := strings.SplitN(k, "|", 2)
			if len(parts) == 2 {
				fmt.Fprintf(&buf, "doclens_watcher_events_total{repo=\"%s\",reason=\"%s\"} %d\n",
					escapePromLabel(parts[0]), escapePromLabel(parts[1]), watchSnap[k])
			}
		}
	}
	_, _ = w.Write(buf.Bytes())
}

func (a *App) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	var uptime float64
	if a.metrics != nil {
		uptime = time.Since(a.metrics.startedAt).Seconds()
	}
	provider := "disabled"
	if a.tts != nil {
		provider = a.tts.ProviderName()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":         "ok",
		"version":        buildVersion,
		"commit":         buildCommit,
		"uptime_seconds": int64(uptime),
		"tts_enabled":    a.ttsAvailable(),
		"tts_provider":   provider,
	})
}

func (a *App) handleReadyz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Cache-Control", "no-store")

	ready := true
	repoChecks := make(map[string]string)
	if a.cfg == nil || len(a.cfg.Repositories) == 0 {
		ready = false
	} else {
		for _, repo := range a.cfg.Repositories {
			info, err := os.Stat(repo.Path)
			if err != nil || !info.IsDir() {
				repoChecks[repo.ID] = "unavailable"
				ready = false
				continue
			}
			f, err := os.Open(repo.Path)
			if err != nil {
				repoChecks[repo.ID] = "unreadable"
				ready = false
				continue
			}
			_ = f.Close()
			repoChecks[repo.ID] = "ok"
		}
	}

	stateStatus := "ok"
	if a.cfg != nil && strings.TrimSpace(a.cfg.StateDir) != "" {
		if info, err := os.Stat(a.cfg.StateDir); err != nil || !info.IsDir() {
			stateStatus = "unavailable"
			ready = false
		}
	}

	statusCode := http.StatusOK
	overall := "ready"
	if !ready {
		statusCode = http.StatusServiceUnavailable
		overall = "not_ready"
	}
	resp := map[string]any{
		"status":    overall,
		"state_dir": stateStatus,
		"repos":     repoChecks,
	}
	if a.rm != nil {
		activeWatches, modes := a.rm.WatcherStats()
		resp["active_watches"] = activeWatches
		resp["sync_modes"] = modes
	}
	writeJSON(w, statusCode, resp)
}

func (a *App) handleMetrics(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	public := a.cfg != nil && a.cfg.MetricsPublic
	if !public && !IsAuthenticated(r, a.sessionSigningKey()) {
		writeJSONError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	if a.metrics == nil {
		writeJSONError(w, http.StatusServiceUnavailable, "metrics unavailable")
		return
	}
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	a.metrics.RenderPrometheus(w, a)
}

// runHealthcheckProbe 供容器 HEALTHCHECK 子命令 `doc-lens healthcheck` 零依赖调用
func runHealthcheckProbe(port int) error {
	if port <= 0 {
		port = 18086
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://127.0.0.1:%d/healthz", port), nil)
	if err != nil {
		return err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("healthz returned HTTP %d", resp.StatusCode)
	}
	return nil
}
