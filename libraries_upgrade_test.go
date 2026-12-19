package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestParseMarkdownFrontmatterYAMLv3(t *testing.T) {
	md := "---\n" +
		"title: \"DocLens: 架构设计\"\n" +
		"date: 2026-12-19\n" +
		"tags:\n" +
		"  - Go\n" +
		"  - \"Frontend, ESM\"\n" +
		"meta:\n" +
		"  owner: zongqir\n" +
		"  score: 98\n" +
		"summary: |\n" +
		"  第一行摘要\n" +
		"  第二行摘要\n" +
		"---\n" +
		"# 正文标题\n"

	fm, raw, body := parseMarkdownFrontmatter(md)
	if fm == nil {
		t.Fatalf("expected non-nil frontmatter")
	}
	if fm["title"] != "DocLens: 架构设计" {
		t.Fatalf("unexpected title: %#v", fm["title"])
	}
	if fm["date"] != "2026-12-19" {
		t.Fatalf("expected date normalized to 2026-12-19, got %#v", fm["date"])
	}
	meta, ok := fm["meta"].(map[string]any)
	if !ok || meta["owner"] != "zongqir" {
		t.Fatalf("expected nested map meta.owner=zongqir, got %#v", fm["meta"])
	}
	summary, _ := fm["summary"].(string)
	if !strings.Contains(summary, "第一行摘要") || !strings.Contains(summary, "第二行摘要") {
		t.Fatalf("expected multiline scalar preserved, got %q", summary)
	}
	if !strings.Contains(raw, "title:") {
		t.Fatalf("expected raw yaml preserved")
	}
	if strings.TrimSpace(body) != "# 正文标题" {
		t.Fatalf("unexpected body: %q", body)
	}

	// 非法 YAML 不应报错或截断正文
	broken := "---\n: [invalid: yaml\n---\n# Still Visible\n"
	fm2, _, body2 := parseMarkdownFrontmatter(broken)
	if fm2 != nil || body2 != broken {
		t.Fatalf("malformed YAML should fall back cleanly, got fm=%v body=%q", fm2, body2)
	}
}

func TestGlobalAPILimiterRateAndIsolation(t *testing.T) {
	lim := NewGlobalAPILimiter()
	defer lim.Stop()

	if !lim.Allow("10.0.0.1", 0.5, 2) {
		t.Fatalf("first request within burst should pass")
	}
	if !lim.Allow("10.0.0.1", 0.5, 2) {
		t.Fatalf("second request within burst should pass")
	}
	if lim.Allow("10.0.0.1", 0.5, 2) {
		t.Fatalf("third immediate request exceeding burst=2 should be blocked")
	}
	if !lim.Allow("10.0.0.2", 0.5, 2) {
		t.Fatalf("distinct IP bucket must remain isolated")
	}
}

func TestSanitizeMarkdownForSpeechGoldmarkAST(t *testing.T) {
	md := "---\n" +
		"title: Test Doc\n" +
		"---\n" +
		"# 核心结论\n\n" +
		"> [!NOTE]\n" +
		"> 这是 **重点** 与 [官方文档](https://example.com) 以及 `go test`。\n\n" +
		"![架构图](./arch.png)\n\n" +
		"```go\n" +
		"# 代码块里的井号不应变成标题\n" +
		"| a | b |\n" +
		"```\n\n" +
		"| 指标 | 数值 |\n" +
		"| --- | --- |\n" +
		"| 延迟 | 12ms |\n\n" +
		"<div class=\"raw\">raw html ignored</div>\n"

	out := sanitizeMarkdownForSpeech(md)
	if strings.Contains(out, "title: Test Doc") {
		t.Fatalf("frontmatter should be stripped, got: %q", out)
	}
	if !strings.Contains(out, "核心结论。") {
		t.Fatalf("heading should end with Chinese period, got: %q", out)
	}
	if strings.Contains(out, "[!NOTE]") || strings.Contains(out, "**") || strings.Contains(out, "https://example.com") {
		t.Fatalf("markdown syntax & alert marker should be stripped, got: %q", out)
	}
	if !strings.Contains(out, "官方文档") || !strings.Contains(out, "go test") {
		t.Fatalf("link label & inline code should be preserved, got: %q", out)
	}
	if strings.Contains(out, "架构图") || strings.Contains(out, "arch.png") {
		t.Fatalf("image should be omitted from speech, got: %q", out)
	}
	if !strings.Contains(out, "[此处为代码块]") || strings.Contains(out, "代码块里的井号") {
		t.Fatalf("fenced code block should be replaced by placeholder, got: %q", out)
	}
	if !strings.Contains(out, "指标，数值。") || !strings.Contains(out, "延迟，12ms。") {
		t.Fatalf("GFM table should be rendered into spoken clauses, got: %q", out)
	}
	if strings.Contains(out, "raw html ignored") {
		t.Fatalf("raw HTML block should be skipped, got: %q", out)
	}
}

func TestFuzzyTitleSearchAndRanking(t *testing.T) {
	tmp := t.TempDir()
	files := []string{
		"architecture-overview.md",
		"doc-lens-guide.md",
		"sub/mermaid-engine.md",
	}
	for _, rel := range files {
		full := filepath.Join(tmp, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte("# "+rel+"\n"), 0644); err != nil {
			t.Fatal(err)
		}
	}

	rm := NewRepoManager([]RepoConfig{{
		ID:          "r1",
		Name:        "TestRepo",
		Path:        tmp,
		RoutePrefix: "/r1",
	}})
	if _, err := rm.GetCachedTree("r1", true); err != nil {
		t.Fatal(err)
	}

	// 缩写模糊搜索：dlg -> doc-lens-guide.md
	hits, err := rm.Search("r1", "dlg", "title", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) == 0 || hits[0].Path != "doc-lens-guide.md" {
		t.Fatalf("expected fuzzy hit doc-lens-guide.md for query 'dlg', got: %#v", hits)
	}

	// 子串精确命中优先级高于模糊命中
	hits2, err := rm.Search("r1", "mermaid", "title", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits2) == 0 || hits2[0].Path != "sub/mermaid-engine.md" || hits2[0].Score < 600 {
		t.Fatalf("expected high-score substring match for 'mermaid', got: %#v", hits2)
	}

	// 同时验证 GetCachedFile 返回 yaml.v3 frontmatter 且 LRU 正常缓存
	fmPath := filepath.Join(tmp, "with-fm.md")
	if err := os.WriteFile(fmPath, []byte("---\ntitle: CachedFM\ntags: [a, b]\n---\n# Body\n"), 0644); err != nil {
		t.Fatal(err)
	}
	doc, err := rm.GetCachedFile(&rm.repos[0], "with-fm.md")
	if err != nil {
		t.Fatal(err)
	}
	if doc.Resp.Frontmatter["title"] != "CachedFM" {
		t.Fatalf("expected backend yaml.v3 frontmatter cached, got %#v", doc.Resp.Frontmatter)
	}
	if rm.docCache.Len() != 1 || rm.docCacheBytes <= 0 {
		t.Fatalf("expected LRU cache populated with positive bytes, len=%d bytes=%d", rm.docCache.Len(), rm.docCacheBytes)
	}
}

func TestRateLimiterBoundedSlidingWindow(t *testing.T) {
	rl := NewRateLimiter()
	defer rl.Stop()

	ip := "192.168.1.9"
	for i := 0; i < 5; i++ {
		if !rl.Allow(ip) {
			t.Fatalf("expected Allow=true before reaching 5 failures (step %d)", i)
		}
		rl.RecordFail(ip)
	}
	if rl.Allow(ip) {
		t.Fatalf("expected Allow=false after 5 recorded failures")
	}
	if !rl.Allow("192.168.1.10") {
		t.Fatalf("distinct IP should not be affected by failed IP")
	}

	rl.Reset(ip)
	if !rl.Allow(ip) {
		t.Fatalf("Reset should clear failure records for IP")
	}

	attemptIP := "10.10.0.7"
	for i := 0; i < 10; i++ {
		if !rl.AllowAttempt(attemptIP) {
			t.Fatalf("expected AllowAttempt=true on attempt %d/10", i+1)
		}
	}
	if rl.AllowAttempt(attemptIP) {
		t.Fatalf("expected AllowAttempt=false on 11th attempt within window")
	}
}

type blockingMockTTSProvider struct {
	calls   atomic.Int32
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (p *blockingMockTTSProvider) Name() string    { return "mock-sf" }
func (p *blockingMockTTSProvider) Available() bool { return true }
func (p *blockingMockTTSProvider) SynthesizeToFile(ctx context.Context, text, voice, outPath string) error {
	p.calls.Add(1)
	p.once.Do(func() { close(p.started) })
	select {
	case <-p.release:
		return os.WriteFile(outPath, bytes.Repeat([]byte("M"), 2048), 0644)
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestTTSSingleflightCallerCancelIsolation(t *testing.T) {
	tm := NewTTSManagerWithConfig(t.TempDir(), 50, TTSConfig{Provider: "disabled"})
	defer tm.Close()

	mock := &blockingMockTTSProvider{
		started: make(chan struct{}),
		release: make(chan struct{}),
	}
	tm.SetProvider(mock)

	ctxA, cancelA := context.WithCancel(context.Background())
	defer cancelA()
	ctxB, cancelB := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelB()

	type result struct {
		path string
		err  error
	}
	resA := make(chan result, 1)
	resB := make(chan result, 1)

	go func() {
		p, err := tm.Synthesize(ctxA, "repo1", "doc.md", "zh-CN-YunyangNeural", 1700000000, "# 标题\n正文内容用于单飞测试。")
		resA <- result{p, err}
	}()

	<-mock.started

	go func() {
		p, err := tm.Synthesize(ctxB, "repo1", "doc.md", "zh-CN-YunyangNeural", 1700000000, "# 标题\n正文内容用于单飞测试。")
		resB <- result{p, err}
	}()

	// 稍候确保第二个请求已加入同一 singleflight 组，再取消第一个请求
	time.Sleep(30 * time.Millisecond)
	cancelA()

	rA := <-resA
	if !errors.Is(rA.err, context.Canceled) {
		t.Fatalf("expected caller A to observe context.Canceled, got path=%q err=%v", rA.path, rA.err)
	}

	// 放行底层合成，验证调用者 B 仍能成功拿到结果且底层 provider 仅执行 1 次
	close(mock.release)
	rB := <-resB
	if rB.err != nil || rB.path == "" {
		t.Fatalf("expected caller B to succeed despite caller A canceling, got path=%q err=%v", rB.path, rB.err)
	}
	if calls := mock.calls.Load(); calls != 1 {
		t.Fatalf("expected singleflight to deduplicate synthesis to 1 provider call, got %d", calls)
	}
}

func TestTreeSingleflightConcurrentDedup(t *testing.T) {
	tmp := t.TempDir()
	if err := os.WriteFile(filepath.Join(tmp, "a.md"), []byte("# A\n"), 0644); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	rm := NewRepoManagerWithContext(ctx, []RepoConfig{{ID: "r1", Name: "R1", Path: tmp, RoutePrefix: "/r1"}})

	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			tree, err := rm.GetCachedTree("r1", true)
			if err != nil {
				errs <- err
				return
			}
			if tree == nil || tree.Root == nil || len(tree.Root.Children) != 1 {
				errs <- errors.New("unexpected tree root children length")
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
}

func TestMetricsLowCardinalityAndHardCap(t *testing.T) {
	cases := map[string]string{
		"/api/content":          "/api/content",
		"/api/auth/login":       "/api/auth/login",
		"/api/share/content":    "/api/share/content",
		"/api/shares/abc123":    "/api/shares/:id",
		"/api/random-probe-999": "/api/unknown",
		"/api/auth/evil-scan":   "/api/unknown",
		"/api/share/evil-probe": "/api/unknown",
		"/raw/docs/a.png":       "/raw/*",
		"/s/share123":           "/s/:id",
		"/js/app.js":            "/static",
		"/docs/readme":          "/spa",
	}
	for input, want := range cases {
		if got := NormalizeRouteLabel(input); got != want {
			t.Fatalf("NormalizeRouteLabel(%q) = %q, want %q", input, got, want)
		}
	}

	reg := NewMetricsRegistry()
	for i := 0; i < 2000; i++ {
		reg.RecordHTTP(fmt.Sprintf("BOGUS_%d", i), fmt.Sprintf("/api/probe-%d", i), 404, time.Millisecond)
	}
	reg.mu.RLock()
	httpSeries := len(reg.httpRequests)
	reg.mu.RUnlock()
	if httpSeries != 1 {
		t.Fatalf("expected all unknown paths & bogus methods to collapse into 1 series, got %d", httpSeries)
	}

	for i := 0; i < maxTTSMetricSeries+50; i++ {
		reg.RecordTTS(fmt.Sprintf("prov-%d", i), "ok")
	}
	reg.mu.RLock()
	ttsSeries := len(reg.ttsEvents)
	reg.mu.RUnlock()
	if ttsSeries > maxTTSMetricSeries+1 {
		t.Fatalf("expected TTS series capped at <= %d, got %d", maxTTSMetricSeries+1, ttsSeries)
	}
}

func TestSearchContextCancellationStopsImmediately(t *testing.T) {
	tmp := t.TempDir()
	if err := os.WriteFile(filepath.Join(tmp, "note.md"), []byte("# Hello\nneedle inside\n"), 0644); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	rm := NewRepoManagerWithContext(ctx, []RepoConfig{{ID: "r1", Name: "R1", Path: tmp, RoutePrefix: "/r1"}})
	defer cancel()

	canceledCtx, cancelReq := context.WithCancel(context.Background())
	cancelReq()
	if _, err := rm.SearchContext(canceledCtx, "r1", "needle", "content", 10); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled on pre-canceled search context, got %v", err)
	}
}

func TestGetCachedFileRejectsDisallowedExtBeforeRead(t *testing.T) {
	tmp := t.TempDir()
	bigBin := filepath.Join(tmp, "huge-archive.zip")
	f, err := os.Create(bigBin)
	if err != nil {
		t.Fatal(err)
	}
	// 创建 12MB 稀疏文件：若先校验扩展名白名单，应返回 file type not allowed 而非 file is too large 或读盘
	if err := f.Truncate(12 * 1024 * 1024); err != nil {
		f.Close()
		t.Fatal(err)
	}
	f.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	rm := NewRepoManagerWithContext(ctx, []RepoConfig{{ID: "r1", Name: "R1", Path: tmp, RoutePrefix: "/r1"}})
	_, err = rm.GetCachedFile(&rm.repos[0], "huge-archive.zip")
	if err == nil || !strings.Contains(err.Error(), "file type not allowed") {
		t.Fatalf("expected disallowed extension rejected before size/read check, got %v", err)
	}
}
