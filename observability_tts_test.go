package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

type mockTTSProvider struct {
	name      string
	available bool
	calls     atomic.Int32
	delay     time.Duration
	failErr   error
	payload   []byte
	onCall    func(ctx context.Context, text, voice string)
}

func (m *mockTTSProvider) Name() string {
	if m.name == "" {
		return "mock"
	}
	return m.name
}

func (m *mockTTSProvider) Available() bool { return m.available }

func (m *mockTTSProvider) SynthesizeToFile(ctx context.Context, text, voice, outPath string) error {
	m.calls.Add(1)
	if m.onCall != nil {
		m.onCall(ctx, text, voice)
	}
	if m.delay > 0 {
		timer := time.NewTimer(m.delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	if m.failErr != nil {
		return m.failErr
	}
	data := m.payload
	if len(data) == 0 {
		data = bytes.Repeat([]byte("M"), 2048)
	}
	return os.WriteFile(outPath, data, 0600)
}

func newTestAppBundle(t *testing.T) (*App, string, string, string) {
	t.Helper()
	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "docs")
	stateDir := filepath.Join(tmpDir, "state")
	_ = os.MkdirAll(filepath.Join(repoDir, "guide"), 0755)
	_ = os.MkdirAll(stateDir, 0755)

	_ = os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("---\ntitle: Root Welcome\ntags: [go, docs]\n---\n# Root Welcome\nHello DocLens search keyword alpha.\n"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "intro.md"), []byte("# Intro Guide\nDetailed content for TTS and search beta.\n"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "page.html"), []byte("<h1>Safe HTML</h1><script>alert(1)</script>"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "icon.svg"), []byte("<svg><script>alert(1)</script></svg>"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "pic.png"), []byte("PNG_RAW_BYTES"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "code.go"), []byte("package demo\nfunc Hi() {}\n"), 0644)

	hash, err := bcrypt.GenerateFromPassword([]byte("testpass123"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("bcrypt failed: %v", err)
	}

	cfg := &Config{
		Port: 18086,
		Host: "127.0.0.1",
		Auth: AuthConfig{
			PasswordHash:  string(hash),
			SessionSecret: "unit_test_secret_0123456789abcdef0123456789",
			SessionDays:   30,
		},
		Repositories: []RepoConfig{{
			ID:          "docs",
			Name:        "Test Docs",
			Path:        repoDir,
			RoutePrefix: "/docs",
		}},
		StateDir:        stateDir,
		AudioCacheMaxMB: 10,
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)

	metrics := NewMetricsRegistry()
	sessions := NewSessionEpochStore(stateDir)
	rm := NewRepoManagerWithContext(ctx, cfg.Repositories)
	tts := NewTTSManagerWithContext(ctx, stateDir, cfg.AudioCacheMaxMB, TTSConfig{Provider: "disabled"})
	t.Cleanup(tts.Close)
	tts.onMetric = metrics.RecordTTS
	lq := NewListenQueueManagerWithContext(ctx, stateDir, rm, tts)
	t.Cleanup(lq.Close)
	sm := NewShareManager(stateDir)
	t.Cleanup(sm.Close)

	app := &App{
		cfg:      cfg,
		rm:       rm,
		tts:      tts,
		lq:       lq,
		sm:       sm,
		sessions: sessions,
		metrics:  metrics,
	}
	return app, repoDir, stateDir, "testpass123"
}

func loginAndGetCookie(t *testing.T, handler http.Handler, password string) *http.Cookie {
	t.Helper()
	body := `{"password":"` + password + `"}`
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", strings.NewReader(body))
	req.RemoteAddr = "127.0.0.1:41001"
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("login failed: %d %s", w.Code, w.Body.String())
	}
	for _, c := range w.Result().Cookies() {
		if c.Name == "doc_lens_session" {
			return c
		}
	}
	t.Fatalf("missing doc_lens_session cookie")
	return nil
}

func TestSecurity_SessionRevocationOnPasswordChangeAndRevokeAll(t *testing.T) {
	app, _, stateDir, pass := newTestAppBundle(t)
	h := app.routes()

	cookie := loginAndGetCookie(t, h, pass)

	// 1. 登录后访问受保护端点应成功
	reqOK := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	reqOK.RemoteAddr = "127.0.0.1:41002"
	reqOK.AddCookie(cookie)
	wOK := httptest.NewRecorder()
	h.ServeHTTP(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for authenticated /api/repos, got %d", wOK.Code)
	}

	// 2. 调用 POST /api/auth/revoke-all 递增 epoch，旧 Cookie 立刻作废且 epoch 持久化
	reqRev := httptest.NewRequest(http.MethodPost, "/api/auth/revoke-all", nil)
	reqRev.RemoteAddr = "127.0.0.1:41002"
	reqRev.AddCookie(cookie)
	wRev := httptest.NewRecorder()
	h.ServeHTTP(wRev, reqRev)
	if wRev.Code != http.StatusOK {
		t.Fatalf("expected 200 from revoke-all, got %d: %s", wRev.Code, wRev.Body.String())
	}

	reqAfterRev := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	reqAfterRev.RemoteAddr = "127.0.0.1:41002"
	reqAfterRev.AddCookie(cookie)
	wAfterRev := httptest.NewRecorder()
	h.ServeHTTP(wAfterRev, reqAfterRev)
	if wAfterRev.Code != http.StatusUnauthorized {
		t.Fatalf("old session cookie must be rejected (401) after revoke-all, got %d", wAfterRev.Code)
	}

	// 验证重启重载 session_epoch 后仍保持新纪元
	reloaded := NewSessionEpochStore(stateDir)
	if reloaded.Current() != 1 {
		t.Fatalf("expected persisted session epoch 1, got %d", reloaded.Current())
	}

	// 3. 重新登录拿到新 Cookie，修改 PasswordHash 后旧 Cookie 立刻失效
	cookie2 := loginAndGetCookie(t, h, pass)
	newHash, _ := bcrypt.GenerateFromPassword([]byte("rotated_pass_456"), bcrypt.MinCost)
	app.cfg.Auth.PasswordHash = string(newHash)

	reqAfterPwd := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	reqAfterPwd.RemoteAddr = "127.0.0.1:41002"
	reqAfterPwd.AddCookie(cookie2)
	wAfterPwd := httptest.NewRecorder()
	h.ServeHTTP(wAfterPwd, reqAfterPwd)
	var me map[string]any
	_ = json.Unmarshal(wAfterPwd.Body.Bytes(), &me)
	if me["authenticated"] != false {
		t.Fatalf("session must be invalidated after password hash rotation, got %+v", me)
	}

	// 4. POST /api/auth/logout?all=true 同样吊销所有设备
	cookie3 := loginAndGetCookie(t, h, "rotated_pass_456")
	reqLogoutAll := httptest.NewRequest(http.MethodPost, "/api/auth/logout?all=true", nil)
	reqLogoutAll.RemoteAddr = "127.0.0.1:41002"
	reqLogoutAll.AddCookie(cookie3)
	wLogoutAll := httptest.NewRecorder()
	h.ServeHTTP(wLogoutAll, reqLogoutAll)
	if wLogoutAll.Code != http.StatusOK {
		t.Fatalf("logout?all=true failed: %d", wLogoutAll.Code)
	}
	if app.sessions.Current() != 2 {
		t.Fatalf("expected session epoch 2 after logout?all=true, got %d", app.sessions.Current())
	}
}

func TestConfig_DetectDocsPathAndCLIOverrides(t *testing.T) {
	// Mode B (/docs 挂载) 必须优先于 /data/docs，即使 /data 也存在
	if got := detectDefaultDocsPath("", true, true); got != "/docs" {
		t.Fatalf("expected /docs when both /docs and /data exist, got %q", got)
	}
	if got := detectDefaultDocsPath("/custom/env", true, true); got != "/custom/env" {
		t.Fatalf("expected env override to win, got %q", got)
	}
	if got := detectDefaultDocsPath("", false, true); got != "/data/docs" {
		t.Fatalf("expected /data/docs for Mode A, got %q", got)
	}
	if got := detectDefaultDocsPath("", false, false); got != "./docs" {
		t.Fatalf("expected ./docs outside container, got %q", got)
	}

	// CLI --dir 与 --port 快捷直起
	dir := t.TempDir()
	cfg := &Config{Port: 18086}
	if err := ApplyCLIQuickOverrides(cfg, dir, 19090); err != nil {
		t.Fatalf("ApplyCLIQuickOverrides failed: %v", err)
	}
	if cfg.Port != 19090 || len(cfg.Repositories) != 1 || cfg.Repositories[0].Path != dir {
		t.Fatalf("unexpected CLI override result: %+v", cfg)
	}
	if err := ApplyCLIQuickOverrides(cfg, filepath.Join(dir, "nonexistent"), 0); err == nil {
		t.Fatalf("expected error for nonexistent --dir")
	}
	fPath := filepath.Join(dir, "file.md")
	_ = os.WriteFile(fPath, []byte("hi"), 0644)
	if err := ApplyCLIQuickOverrides(cfg, fPath, 0); err == nil {
		t.Fatalf("expected error when --dir points to regular file")
	}

	// 环境变量覆盖与健康检查端口解析
	t.Setenv("DOCLENS_TTS_PROVIDER", "openai")
	t.Setenv("DOCLENS_TTS_API_BASE", "https://tts.example.com/v1")
	t.Setenv("DOCLENS_TTS_API_KEY", "sk-test")
	t.Setenv("DOCLENS_TTS_MODEL", "tts-1-hd")
	t.Setenv("DOCLENS_LOG_FORMAT", "json")
	t.Setenv("DOCLENS_LOG_LEVEL", "debug")
	t.Setenv("DOCLENS_METRICS_PUBLIC", "true")
	t.Setenv("DOCLENS_PORT", "19999")
	applyRuntimeEnvOverrides(cfg)
	if cfg.TTS.Provider != "openai" || cfg.TTS.APIBase != "https://tts.example.com/v1" || cfg.LogFormat != "json" || !cfg.MetricsPublic {
		t.Fatalf("runtime env overrides not applied cleanly: %+v", cfg)
	}
	if p := resolveHealthcheckPort(nil); p != 19999 {
		t.Fatalf("expected healthcheck port 19999 from env, got %d", p)
	}
	if p := resolveHealthcheckPort([]string{"-port", "18123"}); p != 18123 {
		t.Fatalf("expected healthcheck port 18123 from flag, got %d", p)
	}
}

func TestHandlersRepo_FullLifecycle(t *testing.T) {
	app, _, _, pass := newTestAppBundle(t)
	h := app.routes()
	cookie := loginAndGetCookie(t, h, pass)

	doGet := func(path string, headers map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.RemoteAddr = "127.0.0.1:42001"
		req.AddCookie(cookie)
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	// 1. /api/tree + ETag 304 + refresh=true + invalid repo
	wTree := doGet("/api/tree?repo=docs", nil)
	if wTree.Code != http.StatusOK || wTree.Header().Get("ETag") == "" {
		t.Fatalf("expected 200 with ETag for /api/tree, got %d", wTree.Code)
	}
	etag := wTree.Header().Get("ETag")
	wTree304 := doGet("/api/tree?repo=docs", map[string]string{"If-None-Match": etag})
	if wTree304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching tree ETag, got %d", wTree304.Code)
	}
	wTreeRef := doGet("/api/tree?repo=docs&refresh=true", nil)
	if wTreeRef.Code != http.StatusOK || !strings.Contains(wTreeRef.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("expected 200 no-store for refresh=true, got %d %q", wTreeRef.Code, wTreeRef.Header().Get("Cache-Control"))
	}
	if wBad := doGet("/api/tree?repo=unknown", nil); wBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unknown repo, got %d", wBad.Code)
	}

	// 2. /api/recent
	wRecent := doGet("/api/recent?repo=docs&limit=5", nil)
	if wRecent.Code != http.StatusOK || !strings.Contains(wRecent.Body.String(), "README.md") {
		t.Fatalf("expected recent files including README.md, got %d %s", wRecent.Code, wRecent.Body.String())
	}

	// 3. /api/content + ETag 304 + explicit repo + 404
	wDoc := doGet("/api/content?path=/docs/README.md", nil)
	if wDoc.Code != http.StatusOK || !strings.Contains(wDoc.Body.String(), "Root Welcome") {
		t.Fatalf("expected README content, got %d %s", wDoc.Code, wDoc.Body.String())
	}
	wDoc304 := doGet("/api/content?repo=docs&path=README.md", map[string]string{"If-None-Match": wDoc.Header().Get("ETag")})
	if wDoc304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching doc ETag, got %d", wDoc304.Code)
	}
	if wMissing := doGet("/api/content?path=/docs/does-not-exist.md", nil); wMissing.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for missing doc, got %d", wMissing.Code)
	}

	// 4. /api/search (empty / title / content)
	if wEmpty := doGet("/api/search?q=", nil); wEmpty.Code != http.StatusOK || strings.TrimSpace(wEmpty.Body.String()) != "[]" {
		t.Fatalf("expected empty JSON array for blank query, got %d %s", wEmpty.Code, wEmpty.Body.String())
	}
	if wTitle := doGet("/api/search?q=intro&mode=title&limit=10", nil); wTitle.Code != http.StatusOK || !strings.Contains(wTitle.Body.String(), "intro.md") {
		t.Fatalf("expected intro.md in title search, got %d %s", wTitle.Code, wTitle.Body.String())
	}
	if wBody := doGet("/api/search?q=alpha&mode=content", nil); wBody.Code != http.StatusOK || !strings.Contains(wBody.Body.String(), "README.md") {
		t.Fatalf("expected README.md in content search, got %d %s", wBody.Code, wBody.Body.String())
	}

	// 5. /raw/ sandbox CSP, allowed media, dedup path, and forbidden extension
	wHTML := doGet("/raw/docs/guide/page.html", nil)
	if wHTML.Code != http.StatusOK || !strings.Contains(wHTML.Header().Get("Content-Security-Policy"), "sandbox") {
		t.Fatalf("expected 200 with sandbox CSP for raw HTML, got %d %q", wHTML.Code, wHTML.Header().Get("Content-Security-Policy"))
	}
	wSVG := doGet("/raw/docs/guide/icon.svg", nil)
	if wSVG.Code != http.StatusOK || !strings.Contains(wSVG.Header().Get("Content-Security-Policy"), "default-src 'none'") {
		t.Fatalf("expected 200 with strict SVG CSP, got %d %q", wSVG.Code, wSVG.Header().Get("Content-Security-Policy"))
	}
	wDedup := doGet("/raw/docs/guide/guide/pic.png", nil)
	if wDedup.Code != http.StatusOK {
		t.Fatalf("expected deduplicated raw image path to succeed, got %d", wDedup.Code)
	}
	wForbid := doGet("/raw/docs/guide/code.go", nil)
	if wForbid.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-raw-allowed .go file, got %d", wForbid.Code)
	}
}

func TestHandlersRepo_ContentBatchETagAndBudgets(t *testing.T) {
	app, repoDir, _, pass := newTestAppBundle(t)
	// 写入一篇超 256KB 大文档与多篇中等文档测试单篇和总包预算
	_ = os.WriteFile(filepath.Join(repoDir, "guide", "huge.md"), bytes.Repeat([]byte("H"), 300*1024), 0644)
	for i := 0; i < 8; i++ {
		_ = os.WriteFile(filepath.Join(repoDir, "guide", fmt.Sprintf("chunk_%02d.md", i)), bytes.Repeat([]byte("C"), 220*1024), 0644)
	}

	h := app.routes()
	cookie := loginAndGetCookie(t, h, pass)

	doBatch := func(body string, authed bool) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/content/batch", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:42009"
		req.Header.Set("Content-Type", "application/json")
		if authed {
			req.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	// 1. 鉴权与方法守卫
	if w := doBatch(`{"items":[]}`, false); w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated batch, got %d", w.Code)
	}
	reqGet := httptest.NewRequest(http.MethodGet, "/api/content/batch", nil)
	reqGet.RemoteAddr = "127.0.0.1:42009"
	reqGet.AddCookie(cookie)
	wGet := httptest.NewRecorder()
	h.ServeHTTP(wGet, reqGet)
	if wGet.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for GET /api/content/batch, got %d", wGet.Code)
	}

	// 2. 首次批拉：正常返回 2 篇 + 跳过超大文件 + 拦截越权路径 + 自动去重
	w1 := doBatch(`{"items":[
		{"path":"/docs/README.md"},
		{"path":"/docs/README.md"},
		{"path":"/docs/guide/intro.md"},
		{"path":"/docs/guide/huge.md"},
		{"path":"/docs/../../etc/passwd"}
	]}`, true)
	if w1.Code != http.StatusOK {
		t.Fatalf("batch request failed: %d %s", w1.Code, w1.Body.String())
	}
	var resp1 struct {
		Items []contentBatchResponseItem `json:"items"`
	}
	if err := json.Unmarshal(w1.Body.Bytes(), &resp1); err != nil {
		t.Fatalf("invalid batch response json: %v", err)
	}
	if len(resp1.Items) != 4 {
		t.Fatalf("expected 4 deduplicated batch items, got %d: %+v", len(resp1.Items), resp1.Items)
	}
	if resp1.Items[0].Doc == nil || resp1.Items[0].ETag == "" {
		t.Fatalf("expected README doc and ETag, got %+v", resp1.Items[0])
	}
	if resp1.Items[2].Skipped != "too_large" || resp1.Items[2].Doc != nil {
		t.Fatalf("expected huge.md skipped as too_large, got %+v", resp1.Items[2])
	}
	if resp1.Items[3].Skipped != "not_found" || resp1.Items[3].Doc != nil {
		t.Fatalf("expected traversal path skipped, got %+v", resp1.Items[3])
	}

	// 3. 元数据增量校验：携带匹配 ETag 时返回 not_modified:true 且零正文回传
	w2 := doBatch(fmt.Sprintf(`{"repo":"docs","items":[{"path":"/docs/README.md","etag":%q},{"path":"/docs/guide/intro.md","etag":"stale-etag"}]}`, resp1.Items[0].ETag), true)
	if w2.Code != http.StatusOK {
		t.Fatalf("incremental batch failed: %d %s", w2.Code, w2.Body.String())
	}
	var resp2 struct {
		Items []contentBatchResponseItem `json:"items"`
	}
	_ = json.Unmarshal(w2.Body.Bytes(), &resp2)
	if len(resp2.Items) != 2 || !resp2.Items[0].NotModified || resp2.Items[0].Doc != nil {
		t.Fatalf("expected README not_modified with nil doc, got %+v", resp2.Items[0])
	}
	if resp2.Items[1].NotModified || resp2.Items[1].Doc == nil {
		t.Fatalf("expected intro.md with stale etag to return full doc, got %+v", resp2.Items[1])
	}

	// 4. 总响应字节硬上限（8 * 220KB = 1.76MB > 1.5MB）必须将尾部超限项标为 budget_exceeded
	var chunkReq []string
	for i := 0; i < 8; i++ {
		chunkReq = append(chunkReq, fmt.Sprintf(`{"path":"/docs/guide/chunk_%02d.md"}`, i))
	}
	w3 := doBatch(`{"items":[`+strings.Join(chunkReq, ",")+`]}`, true)
	var resp3 struct {
		Items []contentBatchResponseItem `json:"items"`
	}
	_ = json.Unmarshal(w3.Body.Bytes(), &resp3)
	budgetSkipped := 0
	for _, it := range resp3.Items {
		if it.Skipped == "budget_exceeded" {
			budgetSkipped++
		}
	}
	if budgetSkipped == 0 {
		t.Fatalf("expected total 1.5MB budget to cap 8x220KB batch, got 0 budget_exceeded items")
	}
}

func TestTTS_SecurityProviderSingleflightAndCachePrune(t *testing.T) {
	// 1. Voice 白名单与路径穿越阻断
	if v, err := NormalizeVoice(""); err != nil || v != defaultListenVoice {
		t.Fatalf("empty voice should normalize to default, got %q err=%v", v, err)
	}
	for _, bad := range []string{"../../etc/passwd", "/../pwn", "zh-CN-YunyangNeural/../../evil", "--malicious", "unknown-voice"} {
		if _, err := NormalizeVoice(bad); !errors.Is(err, ErrInvalidVoice) {
			t.Fatalf("expected ErrInvalidVoice for %q, got %v", bad, err)
		}
	}

	// 2. OpenAI 兼容 HTTP Provider 实测（长文分块 + ID3v2 拼接清洗 + Authorization 头）
	var reqCount atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reqCount.Add(1)
		if r.URL.Path != "/v1/audio/speech" {
			t.Errorf("unexpected endpoint path: %s", r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer sk-unit" {
			t.Errorf("missing bearer auth header: %q", r.Header.Get("Authorization"))
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["voice"] != "onyx" || body["model"] != "tts-1" {
			t.Errorf("unexpected tts payload: %+v", body)
		}
		// 模拟每段 MP3 带有 10+4=14 字节 ID3v2 头 + 1200 字节音频帧
		id3 := []byte{'I', 'D', '3', 3, 0, 0, 0, 0, 0, 4, 'T', 'A', 'G', 'S'}
		frame := bytes.Repeat([]byte{0xFF, 0xFB}, 600)
		_, _ = w.Write(append(id3, frame...))
	}))
	defer srv.Close()

	provider := NewOpenAICompatTTSProvider(TTSConfig{
		Provider: "openai",
		APIBase:  srv.URL + "/v1",
		APIKey:   "sk-unit",
		Model:    "tts-1",
	})
	if !provider.Available() || provider.Name() != "openai" {
		t.Fatalf("expected openai provider to be available")
	}

	longText := strings.Repeat("这是用于验证分块合成的完整句子。", 300) // > 3600 runes -> 2+ chunks
	outMP3 := filepath.Join(t.TempDir(), "merged.mp3")
	if err := provider.SynthesizeToFile(context.Background(), longText, "zh-CN-YunyangNeural", outMP3); err != nil {
		t.Fatalf("OpenAI provider failed: %v", err)
	}
	if reqCount.Load() < 2 {
		t.Fatalf("expected multi-chunk synthesis (>=2 requests), got %d", reqCount.Load())
	}
	merged, _ := os.ReadFile(outMP3)
	// 第一段保留 ID3，后续分段 ID3 被剥离，因此 "ID3" 只应出现 1 次
	if bytes.Count(merged, []byte("ID3")) != 1 {
		t.Fatalf("expected only 1 leading ID3 header after chunk merge, got %d", bytes.Count(merged, []byte("ID3")))
	}

	// 3. Handler 层 voice 校验 + 单飞并发 + 音频流端点 + 缓存清理
	app, _, _, pass := newTestAppBundle(t)
	mock := &mockTTSProvider{
		name:      "mock-tts",
		available: true,
		delay:     40 * time.Millisecond,
		payload:   bytes.Repeat([]byte("A"), 4096),
	}
	app.tts.SetProvider(mock)
	h := app.routes()
	cookie := loginAndGetCookie(t, h, pass)

	// 非法 voice 必须在管理员接口被 400 阻断
	reqBadGen := httptest.NewRequest(http.MethodPost, "/api/audio/generate", strings.NewReader(`{"repo":"docs","path":"guide/intro.md","voice":"../../evil"}`))
	reqBadGen.RemoteAddr = "127.0.0.1:43001"
	reqBadGen.AddCookie(cookie)
	wBadGen := httptest.NewRecorder()
	h.ServeHTTP(wBadGen, reqBadGen)
	if wBadGen.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for malicious voice on /api/audio/generate, got %d", wBadGen.Code)
	}

	reqBadStream := httptest.NewRequest(http.MethodGet, "/api/audio.mp3?repo=docs&path=guide/intro.md&voice=../../evil", nil)
	reqBadStream.RemoteAddr = "127.0.0.1:43001"
	reqBadStream.AddCookie(cookie)
	wBadStream := httptest.NewRecorder()
	h.ServeHTTP(wBadStream, reqBadStream)
	if wBadStream.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for malicious voice on /api/audio.mp3, got %d", wBadStream.Code)
	}

	// /api/audio/voices
	reqVoices := httptest.NewRequest(http.MethodGet, "/api/audio/voices", nil)
	reqVoices.RemoteAddr = "127.0.0.1:43001"
	reqVoices.AddCookie(cookie)
	wVoices := httptest.NewRecorder()
	h.ServeHTTP(wVoices, reqVoices)
	if wVoices.Code != http.StatusOK || !strings.Contains(wVoices.Body.String(), "zh-CN-YunyangNeural") {
		t.Fatalf("expected voices list, got %d", wVoices.Code)
	}

	// 并发单飞测试：5 个并发同时合成同一文档同一音色，只应调用 provider 1 次
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := app.tts.Synthesize(context.Background(), "docs", "guide/intro.md", defaultListenVoice, 12345, "# Title\nHello audio content")
			if err != nil {
				t.Errorf("concurrent Synthesize failed: %v", err)
			}
		}()
	}
	wg.Wait()
	if got := mock.calls.Load(); got != 1 {
		t.Fatalf("expected singleflight to deduplicate to 1 synthesis call, got %d", got)
	}

	// /api/audio?check=true & 实际流式返回
	reqGen := httptest.NewRequest(http.MethodPost, "/api/audio/generate", strings.NewReader(`{"repo":"docs","path":"guide/intro.md"}`))
	reqGen.RemoteAddr = "127.0.0.1:43001"
	reqGen.AddCookie(cookie)
	wGen := httptest.NewRecorder()
	h.ServeHTTP(wGen, reqGen)
	if wGen.Code != http.StatusOK || !strings.Contains(wGen.Body.String(), `"status":"ready"`) {
		t.Fatalf("expected ready audio generation, got %d %s", wGen.Code, wGen.Body.String())
	}

	reqCheck := httptest.NewRequest(http.MethodGet, "/api/audio.mp3?repo=docs&path=guide/intro.md&check=true", nil)
	reqCheck.RemoteAddr = "127.0.0.1:43001"
	reqCheck.AddCookie(cookie)
	wCheck := httptest.NewRecorder()
	h.ServeHTTP(wCheck, reqCheck)
	if wCheck.Code != http.StatusOK || !strings.Contains(wCheck.Body.String(), `"cached":true`) {
		t.Fatalf("expected cached:true, got %d %s", wCheck.Code, wCheck.Body.String())
	}

	reqStream := httptest.NewRequest(http.MethodGet, "/api/audio.mp3?repo=docs&path=guide/intro.md", nil)
	reqStream.RemoteAddr = "127.0.0.1:43001"
	reqStream.AddCookie(cookie)
	wStream := httptest.NewRecorder()
	h.ServeHTTP(wStream, reqStream)
	if wStream.Code != http.StatusOK || wStream.Header().Get("Content-Type") != "audio/mpeg" || wStream.Body.Len() != 4096 {
		t.Fatalf("expected 4096-byte audio/mpeg stream, got %d ct=%q len=%d", wStream.Code, wStream.Header().Get("Content-Type"), wStream.Body.Len())
	}

	// 测试 pruneCache 淘汰最旧 MP3 与清理过期 .tmp 文件
	tmSmall := NewTTSManagerWithConfig(t.TempDir(), 1, TTSConfig{Provider: "disabled"})
	tmSmall.maxCacheBytes = 5000
	oldFile := filepath.Join(tmSmall.cacheDir, "old.mp3")
	newFile := filepath.Join(tmSmall.cacheDir, "new.mp3")
	staleTmp := filepath.Join(tmSmall.cacheDir, "orphan.mp3.tmp.1")
	_ = os.WriteFile(oldFile, bytes.Repeat([]byte("1"), 3500), 0600)
	_ = os.WriteFile(newFile, bytes.Repeat([]byte("2"), 3500), 0600)
	_ = os.WriteFile(staleTmp, []byte("tmp"), 0600)
	oldTime := time.Now().Add(-2 * time.Hour)
	_ = os.Chtimes(oldFile, oldTime, oldTime)
	_ = os.Chtimes(staleTmp, oldTime, oldTime)
	tmSmall.pruneCache()
	if _, err := os.Stat(oldFile); !os.IsNotExist(err) {
		t.Fatalf("expected oldest mp3 to be pruned")
	}
	if _, err := os.Stat(newFile); err != nil {
		t.Fatalf("expected newest mp3 to survive pruning")
	}
	if _, err := os.Stat(staleTmp); !os.IsNotExist(err) {
		t.Fatalf("expected stale tmp file to be deleted")
	}
}

func TestListenQueue_CRUDAndGracefulCancel(t *testing.T) {
	app, _, _, pass := newTestAppBundle(t)
	started := make(chan struct{}, 1)
	canceled := make(chan struct{}, 1)
	app.tts.SetProvider(&mockTTSProvider{
		name:      "slow-mock",
		available: true,
		delay:     5 * time.Second,
		onCall: func(ctx context.Context, _, _ string) {
			select {
			case started <- struct{}{}:
			default:
			}
			go func() {
				<-ctx.Done()
				select {
				case canceled <- struct{}{}:
				default:
				}
			}()
		},
	})
	h := app.routes()
	cookie := loginAndGetCookie(t, h, pass)

	// 0 条记录时 /api/listen-queue、/api/shares、/api/search 必须返回空数组 [] 而非 JSON null，防止前端 .some()/.length 崩溃
	reqInitQ := httptest.NewRequest(http.MethodGet, "/api/listen-queue", nil)
	reqInitQ.RemoteAddr = "127.0.0.1:44001"
	reqInitQ.AddCookie(cookie)
	wInitQ := httptest.NewRecorder()
	h.ServeHTTP(wInitQ, reqInitQ)
	if wInitQ.Code != http.StatusOK || !strings.Contains(wInitQ.Body.String(), `"items":[]`) {
		t.Fatalf("empty listen queue must serialize items as [], got %d %s", wInitQ.Code, wInitQ.Body.String())
	}

	reqEmptyShares := httptest.NewRequest(http.MethodGet, "/api/shares", nil)
	reqEmptyShares.RemoteAddr = "127.0.0.1:44001"
	reqEmptyShares.AddCookie(cookie)
	wEmptyShares := httptest.NewRecorder()
	h.ServeHTTP(wEmptyShares, reqEmptyShares)
	if wEmptyShares.Code != http.StatusOK || strings.TrimSpace(wEmptyShares.Body.String()) != "[]" {
		t.Fatalf("empty /api/shares must serialize as [], got %d %s", wEmptyShares.Code, wEmptyShares.Body.String())
	}

	reqEmptySearch := httptest.NewRequest(http.MethodGet, "/api/search?q=no_such_hit_zz999&mode=title", nil)
	reqEmptySearch.RemoteAddr = "127.0.0.1:44001"
	reqEmptySearch.AddCookie(cookie)
	wEmptySearch := httptest.NewRecorder()
	h.ServeHTTP(wEmptySearch, reqEmptySearch)
	if wEmptySearch.Code != http.StatusOK || strings.TrimSpace(wEmptySearch.Body.String()) != "[]" {
		t.Fatalf("empty /api/search must serialize as [], got %d %s", wEmptySearch.Code, wEmptySearch.Body.String())
	}

	// POST 添加队列并触发后台 prepare
	reqAdd := httptest.NewRequest(http.MethodPost, "/api/listen-queue", strings.NewReader(`{"repoID":"docs","path":"guide/intro.md","title":"Intro"}`))
	reqAdd.RemoteAddr = "127.0.0.1:44001"
	reqAdd.AddCookie(cookie)
	wAdd := httptest.NewRecorder()
	h.ServeHTTP(wAdd, reqAdd)
	if wAdd.Code != http.StatusOK {
		t.Fatalf("expected 200 adding listen item, got %d %s", wAdd.Code, wAdd.Body.String())
	}
	var addResp struct {
		Item  ListenItem `json:"item"`
		Added bool       `json:"added"`
	}
	_ = json.Unmarshal(wAdd.Body.Bytes(), &addResp)
	if !addResp.Added || addResp.Item.ID == "" {
		t.Fatalf("unexpected addResp: %+v", addResp)
	}

	// 等待后台 prepare 启动，然后更新进度、查询快照、删除
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("expected background prepare to start")
	}

	reqProg := httptest.NewRequest(http.MethodPost, "/api/listen-progress", strings.NewReader(`{"id":"`+addResp.Item.ID+`","position":42.5,"status":"playing"}`))
	reqProg.RemoteAddr = "127.0.0.1:44001"
	reqProg.AddCookie(cookie)
	wProg := httptest.NewRecorder()
	h.ServeHTTP(wProg, reqProg)
	if wProg.Code != http.StatusNoContent {
		t.Fatalf("expected 204 updating progress, got %d", wProg.Code)
	}

	reqGet := httptest.NewRequest(http.MethodGet, "/api/listen-queue", nil)
	reqGet.RemoteAddr = "127.0.0.1:44001"
	reqGet.AddCookie(cookie)
	wGet := httptest.NewRecorder()
	h.ServeHTTP(wGet, reqGet)
	if wGet.Code != http.StatusOK || !strings.Contains(wGet.Body.String(), "42.5") {
		t.Fatalf("expected updated queue progress, got %d %s", wGet.Code, wGet.Body.String())
	}

	// 停机取消：Close() 必须立刻取消正在进行的 5s 合成并在 1s 内返回（模拟 SIGTERM 先停 TTS 与队列）
	closeDone := make(chan struct{})
	go func() {
		app.tts.Close()
		app.lq.Close()
		close(closeDone)
	}()
	select {
	case <-canceled:
	case <-time.After(1 * time.Second):
		t.Fatalf("expected Close() to cancel in-flight prepare context")
	}
	select {
	case <-closeDone:
	case <-time.After(1 * time.Second):
		t.Fatalf("expected Close() to return promptly after cancellation")
	}

	// 删除单条与清空
	reqDel := httptest.NewRequest(http.MethodDelete, "/api/listen-queue?id="+addResp.Item.ID, nil)
	reqDel.RemoteAddr = "127.0.0.1:44001"
	reqDel.AddCookie(cookie)
	wDel := httptest.NewRecorder()
	h.ServeHTTP(wDel, reqDel)
	if wDel.Code != http.StatusNoContent {
		t.Fatalf("expected 204 deleting queue item, got %d", wDel.Code)
	}
}

func TestObservability_HealthReadyMetricsLoggingAndAssetVersioning(t *testing.T) {
	app, repoDir, _, pass := newTestAppBundle(t)
	h := app.routes()
	cookie := loginAndGetCookie(t, h, pass)

	// 1. /healthz & /readyz 免鉴权且响应正确
	wHealth := httptest.NewRecorder()
	reqHealth := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	reqHealth.Header.Set("X-Request-ID", "trace-ok-123")
	h.ServeHTTP(wHealth, reqHealth)
	if wHealth.Code != http.StatusOK || wHealth.Header().Get("X-Request-ID") != "trace-ok-123" {
		t.Fatalf("healthz failed: code=%d reqID=%q body=%s", wHealth.Code, wHealth.Header().Get("X-Request-ID"), wHealth.Body.String())
	}

	// 非法含换行 X-Request-ID 必须被丢弃并重新生成，防止日志注入
	wBadID := httptest.NewRecorder()
	reqBadID := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	reqBadID.Header.Set("X-Request-ID", "evil\ninjected")
	h.ServeHTTP(wBadID, reqBadID)
	if gotID := wBadID.Header().Get("X-Request-ID"); strings.Contains(gotID, "\n") || gotID == "" {
		t.Fatalf("expected sanitized generated request ID, got %q", gotID)
	}

	wReady := httptest.NewRecorder()
	h.ServeHTTP(wReady, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if wReady.Code != http.StatusOK || strings.Contains(wReady.Body.String(), repoDir) {
		t.Fatalf("readyz must be 200 and not leak host path: code=%d body=%s", wReady.Code, wReady.Body.String())
	}

	// 2. /api/metrics 默认需要鉴权，已登录后输出 Prometheus 指标
	wMetrics401 := httptest.NewRecorder()
	h.ServeHTTP(wMetrics401, httptest.NewRequest(http.MethodGet, "/api/metrics", nil))
	if wMetrics401.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/metrics, got %d", wMetrics401.Code)
	}

	reqMetrics := httptest.NewRequest(http.MethodGet, "/api/metrics", nil)
	reqMetrics.RemoteAddr = "127.0.0.1:45001"
	reqMetrics.AddCookie(cookie)
	wMetrics := httptest.NewRecorder()
	h.ServeHTTP(wMetrics, reqMetrics)
	prom := wMetrics.Body.String()
	if wMetrics.Code != http.StatusOK || !strings.Contains(prom, "doclens_http_requests_total") || !strings.Contains(prom, "doclens_doc_cache_bytes") {
		t.Fatalf("unexpected prometheus metrics output: %d %s", wMetrics.Code, prom)
	}

	// 3. 懒加载第三方库缓存策略：无 ?v= 禁止 immutable，带精准 ?v= 才 immutable
	wIdx := httptest.NewRecorder()
	h.ServeHTTP(wIdx, httptest.NewRequest(http.MethodGet, "/", nil))
	if !strings.Contains(wIdx.Body.String(), `name="doclens-asset-hashes"`) || strings.Contains(wIdx.Body.String(), "__DOCLENS_ASSET_HASHES__") {
		t.Fatalf("index.html must inject resolved doclens-asset-hashes meta")
	}
	wNoVer := httptest.NewRecorder()
	h.ServeHTTP(wNoVer, httptest.NewRequest(http.MethodGet, "/js/mermaid.min.js", nil))
	if strings.Contains(wNoVer.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("unversioned /js/mermaid.min.js must not be cached as immutable: %q", wNoVer.Header().Get("Cache-Control"))
	}

	// 4. Gzip 真实写入压缩与解压还原校验
	reqGzip := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	reqGzip.Header.Set("Accept-Encoding", "gzip")
	wGzip := httptest.NewRecorder()
	h.ServeHTTP(wGzip, reqGzip)
	if wGzip.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding")
	}
	gr, err := gzip.NewReader(bytes.NewReader(wGzip.Body.Bytes()))
	if err != nil {
		t.Fatalf("invalid gzip stream: %v", err)
	}
	plain, _ := io.ReadAll(gr)
	_ = gr.Close()
	if !strings.Contains(string(plain), `"version"`) {
		t.Fatalf("unexpected decompressed payload: %s", string(plain))
	}

	// 5. 多代日志轮转与结构化 JSON 日志
	logPath := filepath.Join(t.TempDir(), "access.log")
	rw, err := newRotatingLogWriter(logPath, 64)
	if err != nil {
		t.Fatalf("newRotatingLogWriter failed: %v", err)
	}
	var jsonBuf bytes.Buffer
	logger := setupStructuredLogger("json", "info", io.MultiWriter(rw, &jsonBuf))
	for i := 0; i < 6; i++ {
		logger.Info("rot_test", "seq", i, "msg", strings.Repeat("x", 40))
	}
	_ = rw.Close()
	if _, err := os.Stat(logPath + ".1"); err != nil {
		t.Fatalf("expected rotated backup .1 to exist: %v", err)
	}
	if !strings.Contains(jsonBuf.String(), `"msg":"rot_test"`) {
		t.Fatalf("expected JSON structured log output, got %s", jsonBuf.String())
	}

	// 6. runHealthcheckProbe 针对真实监听端口验证
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	srv := &http.Server{Handler: h}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()
	port := ln.Addr().(*net.TCPAddr).Port
	if err := runHealthcheckProbe(port); err != nil {
		t.Fatalf("runHealthcheckProbe failed against live server: %v", err)
	}

	// 7. 仓库目录失效时 /readyz 必须返回 503
	_ = os.RemoveAll(repoDir)
	wNotReady := httptest.NewRecorder()
	h.ServeHTTP(wNotReady, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if wNotReady.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when repo dir missing, got %d", wNotReady.Code)
	}
}

func TestDockerHardening_PasswordIdempotency_MultiRepo_Proxies_Healthcheck(t *testing.T) {
	// 1. DOCLENS_INITIAL_PASSWORD 重启幂等：同密码不重算 bcrypt 哈希、不踢掉已有会话、不保留明文到 InitialPass
	tmpDir := t.TempDir()
	cfgPath := filepath.Join(tmpDir, "config.yaml")
	t.Setenv("DOCLENS_INITIAL_PASSWORD", "stable_secret_999")
	t.Setenv("DOCLENS_STATE_DIR", filepath.Join(tmpDir, "state"))
	t.Setenv("DOCLENS_DOCS_DIR", filepath.Join(tmpDir, "docs"))

	cfg1, err := LoadConfig(cfgPath)
	if err != nil {
		t.Fatalf("first LoadConfig failed: %v", err)
	}
	if cfg1.Auth.InitialPass != "" {
		t.Fatalf("expected InitialPass to be stripped after hashing, got %q", cfg1.Auth.InitialPass)
	}
	if cfg1.Auth.UsingDefaultPass {
		t.Fatalf("expected UsingDefaultPass=false for custom password")
	}
	hash1 := cfg1.Auth.PasswordHash
	key1 := DeriveSessionSigningKey(cfg1.Auth.SessionSecret, hash1, 0)

	// 第二次以完全相同的环境变量重启加载，PasswordHash 与会话密钥必须逐字节一致
	cfg2, err := LoadConfig(cfgPath)
	if err != nil {
		t.Fatalf("second LoadConfig failed: %v", err)
	}
	if cfg2.Auth.PasswordHash != hash1 {
		t.Fatalf("same DOCLENS_INITIAL_PASSWORD must keep identical bcrypt hash across restarts")
	}
	if key2 := DeriveSessionSigningKey(cfg2.Auth.SessionSecret, cfg2.Auth.PasswordHash, 0); key2 != key1 {
		t.Fatalf("session signing key changed across restart despite unchanged password")
	}

	// 密码修改后，必须立即更新哈希并使旧会话密钥作废
	t.Setenv("DOCLENS_INITIAL_PASSWORD", "rotated_secret_000")
	cfg3, err := LoadConfig(cfgPath)
	if err != nil {
		t.Fatalf("third LoadConfig failed: %v", err)
	}
	if cfg3.Auth.PasswordHash == hash1 || !VerifyPassword(cfg3.Auth.PasswordHash, "rotated_secret_000") {
		t.Fatalf("rotated password must update bcrypt hash")
	}
	if key3 := DeriveSessionSigningKey(cfg3.Auth.SessionSecret, cfg3.Auth.PasswordHash, 0); key3 == key1 {
		t.Fatalf("rotated password must invalidate previous session signing key")
	}
	rawCfg, _ := os.ReadFile(cfgPath)
	if strings.Contains(string(rawCfg), "rotated_secret_000") || strings.Contains(string(rawCfg), "stable_secret_999") {
		t.Fatalf("plaintext password leaked into persisted config.yaml")
	}

	// 2. healthcheck 读取 config.yaml 自定义端口（未传 -port 与 DOCLENS_PORT 时）
	t.Setenv("DOCLENS_PORT", "")
	customCfgPath := filepath.Join(tmpDir, "custom-port.yaml")
	_ = os.WriteFile(customCfgPath, []byte("port: 19876\nhost: 0.0.0.0\n"), 0600)
	if p := resolveHealthcheckPort([]string{"-config", customCfgPath}); p != 19876 {
		t.Fatalf("expected healthcheck to read port 19876 from config.yaml, got %d", p)
	}

	// 3. Mode A + Mode B 混挂防静默无视：/data/docs 仅为空/欢迎页时自动切换至 /docs；含真实文件时双仓共存
	modeBase := t.TempDir()
	dataDocsEmpty := filepath.Join(modeBase, "data-docs-empty")
	mountedDocs := filepath.Join(modeBase, "mounted-docs")
	_ = os.MkdirAll(dataDocsEmpty, 0755)
	_ = os.MkdirAll(mountedDocs, 0755)
	_ = os.WriteFile(filepath.Join(dataDocsEmpty, "README.md"), []byte(welcomeDocHeader+" 🔍\n"), 0644)

	cfgAB := &Config{
		Repositories: []RepoConfig{{ID: "docs", Name: "Docs", Path: "/data/docs", RoutePrefix: "/docs"}},
	}
	// 指向真实目录验证空欢迎页逻辑
	cfgAB.Repositories[0].Path = dataDocsEmpty
	if !dirHasOnlyWelcomeOrEmpty(dataDocsEmpty) {
		t.Fatalf("expected welcome-only dir to be recognized as placeholder")
	}
	cfgAB.Repositories[0].Path = "/data/docs"
	applyMountedReposWithRoots(cfgAB, "", mountedDocs, dataDocsEmpty, filepath.Join(modeBase, "no-repos"))
	if len(cfgAB.Repositories) != 1 || cfgAB.Repositories[0].Path != mountedDocs {
		t.Fatalf("expected empty placeholder /data/docs to switch to mounted /docs, got %+v", cfgAB.Repositories)
	}

	// 4. Mode C /repos 多仓零 YAML 自动发现 + .doclens.yaml 自定义显示名 + 跳过软链
	reposRoot := filepath.Join(modeBase, "repos")
	alphaDir := filepath.Join(reposRoot, "alpha")
	betaDir := filepath.Join(reposRoot, "Beta Notes")
	_ = os.MkdirAll(alphaDir, 0755)
	_ = os.MkdirAll(betaDir, 0755)
	_ = os.MkdirAll(filepath.Join(reposRoot, ".hidden"), 0755)
	_ = os.WriteFile(filepath.Join(betaDir, ".doclens.yaml"), []byte("name: \"贝塔笔记\"\ndescription: \"自定义描述\"\nignore_dirs:\n  - draft\n"), 0644)
	outsideDir := t.TempDir()
	_ = os.Symlink(outsideDir, filepath.Join(reposRoot, "escape-link"))

	cfgC := &Config{
		Repositories: []RepoConfig{{ID: "docs", Name: "Docs", Path: "/data/docs", RoutePrefix: "/docs"}},
	}
	applyMountedReposWithRoots(cfgC, "", filepath.Join(modeBase, "no-docs"), dataDocsEmpty, reposRoot)
	if len(cfgC.Repositories) != 2 {
		t.Fatalf("expected 2 discovered repos (skipping .hidden and symlink), got %+v", cfgC.Repositories)
	}
	if cfgC.Repositories[0].ID != "beta-notes" || cfgC.Repositories[0].Name != "贝塔笔记" || cfgC.Repositories[0].RoutePrefix != "/beta-notes" {
		t.Fatalf("unexpected metadata override for beta-notes: %+v", cfgC.Repositories[0])
	}
	if cfgC.Repositories[1].ID != "alpha" || cfgC.Repositories[1].RoutePrefix != "/alpha" {
		t.Fatalf("unexpected alpha repo config: %+v", cfgC.Repositories[1])
	}

	// 5. trusted_proxies 默认仅信回环：拦截 Docker 桥接网关 172.17.0.1 伪造 X-Forwarded-For；private 关键字显式放行
	SetTrustedProxies(nil)
	defer SetTrustedProxies(nil)
	reqBridge := httptest.NewRequest(http.MethodGet, "/api/repos", nil)
	reqBridge.RemoteAddr = "172.17.0.1:45678"
	reqBridge.Header.Set("X-Forwarded-For", "9.9.9.9")
	if gotIP := GetClientIP(reqBridge); gotIP != "172.17.0.1" {
		t.Fatalf("default trusted_proxies must NOT trust Docker bridge 172.17.0.1, got spoofed %q", gotIP)
	}
	t.Setenv("DOCLENS_TRUSTED_PROXIES", "private")
	cfgProxy := &Config{}
	applyRuntimeEnvOverrides(cfgProxy)
	SetTrustedProxies(cfgProxy.TrustedProxies)
	if gotIP := GetClientIP(reqBridge); gotIP != "9.9.9.9" {
		t.Fatalf("DOCLENS_TRUSTED_PROXIES=private must trust 172.17.0.1 proxy header, got %q", gotIP)
	}
}
