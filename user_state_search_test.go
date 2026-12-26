package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestUserStatePersistenceAndAPI(t *testing.T) {
	stateDir := t.TempDir()
	us := NewUserStateManager(stateDir)

	favs := []UserFavoriteItem{
		{Type: "file", Path: "/docs/a.md", Name: "a.md", RepoID: "docs", Timestamp: 1000},
		{Type: "file", Path: "/docs/a.md", Name: "a.md", RepoID: "docs", Timestamp: 999}, // dup
		{Type: "dir", Path: "guide", FullRoute: "/docs/guide", Name: "guide", RepoID: "docs", Timestamp: 1001},
	}
	recent := []UserRecentRead{
		{Path: "/docs/a.md", Name: "a.md", RepoID: "docs", Timestamp: 2000},
	}
	scrolls := map[string]UserScrollPos{
		"/docs/a.md": {Top: 420, Ratio: 0.45, UpdatedAt: 3000},
	}

	updated, err := us.ApplyPatch(UserStatePatch{
		Favorites:       &favs,
		RecentReads:     &recent,
		ScrollPositions: scrolls,
	})
	if err != nil {
		t.Fatalf("ApplyPatch failed: %v", err)
	}
	if len(updated.Favorites) != 2 {
		t.Fatalf("expected 2 deduplicated favorites, got %d", len(updated.Favorites))
	}
	if updated.ScrollPositions["/docs/a.md"].Top != 420 {
		t.Fatalf("expected scroll top 420, got %v", updated.ScrollPositions["/docs/a.md"].Top)
	}

	// Partial update of scroll position must NOT clobber favorites or recent reads
	staleScroll := map[string]UserScrollPos{
		"/docs/a.md": {Top: 100, Ratio: 0.1, UpdatedAt: 2000}, // older -> ignored
		"/docs/b.md": {Top: 800, Ratio: 0.8, UpdatedAt: 4000},
	}
	afterScroll, err := us.ApplyPatch(UserStatePatch{ScrollPositions: staleScroll})
	if err != nil {
		t.Fatalf("partial ApplyPatch failed: %v", err)
	}
	if len(afterScroll.Favorites) != 2 || len(afterScroll.RecentReads) != 1 {
		t.Fatalf("partial patch clobbered favorites/recent: %+v", afterScroll)
	}
	if afterScroll.ScrollPositions["/docs/a.md"].Top != 420 {
		t.Fatalf("older scroll update should not overwrite newer position, got %v", afterScroll.ScrollPositions["/docs/a.md"].Top)
	}
	if afterScroll.ScrollPositions["/docs/b.md"].Top != 800 {
		t.Fatalf("new scroll position missing: %+v", afterScroll.ScrollPositions)
	}

	// Reload from disk verifies atomic persistence
	reloaded := NewUserStateManager(stateDir).Snapshot()
	if len(reloaded.Favorites) != 2 || reloaded.ScrollPositions["/docs/b.md"].Top != 800 {
		t.Fatalf("reloaded state mismatch: %+v", reloaded)
	}

	// HTTP endpoint auth + PUT/GET roundtrip
	app := &App{
		cfg:      &Config{Auth: AuthConfig{SessionSecret: "test-secret", PasswordHash: "hash"}},
		sessions: NewSessionEpochStore(stateDir),
		us:       us,
	}
	tok, err := CreateSessionToken(app.sessionSigningKey(), 7)
	if err != nil {
		t.Fatalf("CreateSessionToken failed: %v", err)
	}
	h := app.routes()

	// Unauthenticated must be 401
	wUnauth := httptest.NewRecorder()
	h.ServeHTTP(wUnauth, httptest.NewRequest(http.MethodGet, "/api/user-state", nil))
	if wUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", wUnauth.Code)
	}

	// Authenticated PUT + GET
	body := bytes.NewBufferString(`{"scroll_positions":{"/docs/c.md":{"top":123,"ratio":0.25,"updatedAt":5000}}}`)
	reqPut := httptest.NewRequest(http.MethodPut, "/api/user-state", body)
	reqPut.AddCookie(&http.Cookie{Name: "doc_lens_session", Value: tok})
	wPut := httptest.NewRecorder()
	h.ServeHTTP(wPut, reqPut)
	if wPut.Code != http.StatusOK {
		t.Fatalf("expected 200 on PUT /api/user-state, got %d: %s", wPut.Code, wPut.Body.String())
	}

	reqGet := httptest.NewRequest(http.MethodGet, "/api/user-state", nil)
	reqGet.AddCookie(&http.Cookie{Name: "doc_lens_session", Value: tok})
	wGet := httptest.NewRecorder()
	h.ServeHTTP(wGet, reqGet)
	if wGet.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET /api/user-state, got %d", wGet.Code)
	}
	var got UserState
	if err := json.Unmarshal(wGet.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode user state failed: %v", err)
	}
	if got.ScrollPositions["/docs/c.md"].Top != 123 {
		t.Fatalf("expected persisted scroll top 123, got %+v", got.ScrollPositions)
	}
}

func TestMultiTermSearchAndPDFHandling(t *testing.T) {
	repoDir := t.TempDir()
	stateDir := t.TempDir()

	if err := os.WriteFile(filepath.Join(repoDir, "docker-guide.md"), []byte("# 容器部署\n\n配置网络与代理隧道。\n使用 scratch 镜像运行。\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "only-one.md"), []byte("# Docker\n\n只有容器没有另一个关键词。\n"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, "report.pdf"), []byte("%PDF-1.4\nfake pdf payload docker 代理\n"), 0644); err != nil {
		t.Fatal(err)
	}

	repos := []RepoConfig{{ID: "docs", Name: "Docs", Path: repoDir, RoutePrefix: "/docs"}}
	rm := NewRepoManager(repos)
	defer rm.Close()

	// 1. Multi-term content AND search matches cross-line + filename terms, excludes single-term doc and binary PDF
	res, err := rm.Search("docs", "docker 代理", "content", 20)
	if err != nil {
		t.Fatalf("Search content failed: %v", err)
	}
	if len(res) != 1 || res[0].Path != "docker-guide.md" {
		t.Fatalf("expected only docker-guide.md for multi-term AND search, got %+v", res)
	}

	// 2. Multi-term title search
	titleRes, err := rm.Search("docs", "docker guide", "title", 20)
	if err != nil {
		t.Fatalf("Search title failed: %v", err)
	}
	if len(titleRes) == 0 || titleRes[0].Path != "docker-guide.md" {
		t.Fatalf("expected docker-guide.md in multi-term title search, got %+v", titleRes)
	}

	// 3. GetCachedFile on PDF returns type="pdf" with empty Content
	pdfCached, err := rm.GetCachedFile(&repos[0], "report.pdf")
	if err != nil {
		t.Fatalf("GetCachedFile(report.pdf) failed: %v", err)
	}
	if pdfCached.Resp.Type != "pdf" || pdfCached.Resp.Content != "" {
		t.Fatalf("expected pdf metadata response with empty content, got type=%q len=%d", pdfCached.Resp.Type, len(pdfCached.Resp.Content))
	}

	// 4. /raw/ serves .pdf inline with safe headers, while single-doc share blocks sibling .pdf
	cfg := &Config{
		Repositories: repos,
		StateDir:     stateDir,
		Auth:         AuthConfig{SessionSecret: "s", PasswordHash: "h"},
	}
	sm := NewShareManager(stateDir)
	defer sm.Close()
	app := &App{
		cfg:      cfg,
		rm:       rm,
		sm:       sm,
		sessions: NewSessionEpochStore(stateDir),
		tts:      NewTTSManagerWithConfig(stateDir, 10, TTSConfig{Provider: "disabled"}),
	}
	defer app.tts.Close()
	tok, _ := CreateSessionToken(app.sessionSigningKey(), 7)
	h := app.routes()

	reqRawPDF := httptest.NewRequest(http.MethodGet, "/raw/docs/report.pdf", nil)
	reqRawPDF.AddCookie(&http.Cookie{Name: "doc_lens_session", Value: tok})
	wPDF := httptest.NewRecorder()
	h.ServeHTTP(wPDF, reqRawPDF)
	if wPDF.Code != http.StatusOK {
		t.Fatalf("expected 200 for authenticated /raw/*.pdf, got %d", wPDF.Code)
	}
	if !strings.Contains(wPDF.Header().Get("Content-Disposition"), "inline") {
		t.Fatalf("expected inline Content-Disposition for pdf, got %q", wPDF.Header().Get("Content-Disposition"))
	}

	// Create single-doc share for docker-guide.md and verify tts_enabled=false + sibling PDF blocked
	sh, err := sm.CreateShare("docs", "docker-guide.md", "Docker Guide", 7, "", "doc")
	if err != nil {
		t.Fatalf("CreateShare failed: %v", err)
	}
	wShareContent := httptest.NewRecorder()
	h.ServeHTTP(wShareContent, httptest.NewRequest(http.MethodGet, "/api/share/content?id="+sh.ID, nil))
	if wShareContent.Code != http.StatusOK {
		t.Fatalf("share content status=%d", wShareContent.Code)
	}
	var sc map[string]any
	if err := json.Unmarshal(wShareContent.Body.Bytes(), &sc); err != nil {
		t.Fatal(err)
	}
	if v, ok := sc["tts_enabled"].(bool); !ok || v != false {
		t.Fatalf("expected tts_enabled=false in share content, got %#v", sc["tts_enabled"])
	}

	wSharePDF := httptest.NewRecorder()
	h.ServeHTTP(wSharePDF, httptest.NewRequest(http.MethodGet, "/api/share/raw?id="+sh.ID+"&file=report.pdf", nil))
	if wSharePDF.Code != http.StatusForbidden {
		t.Fatalf("single-doc share must forbid sibling pdf, got %d", wSharePDF.Code)
	}
}

func TestUserStateAsyncDebounceAndCloseFlush(t *testing.T) {
	stateDir := t.TempDir()
	us := NewUserStateManagerWithDebounce(stateDir, 120*time.Millisecond)

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		idx := i
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := us.ApplyPatch(UserStatePatch{
				ScrollPositions: map[string]UserScrollPos{
					fmt.Sprintf("/docs/p%d.md", idx): {Top: float64(100 + idx*10), Ratio: 0.4, UpdatedAt: int64(5000 + idx)},
				},
			})
			if err != nil {
				t.Errorf("concurrent ApplyPatch %d failed: %v", idx, err)
			}
			_ = us.Snapshot()
		}()
	}
	wg.Wait()

	// Close 必须同步落盘全部脏状态
	if err := us.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}

	reloaded := NewUserStateManager(stateDir).Snapshot()
	if len(reloaded.ScrollPositions) != 8 {
		t.Fatalf("expected 8 persisted scroll positions after Close(), got %d", len(reloaded.ScrollPositions))
	}
	if reloaded.ScrollPositions["/docs/p7.md"].Top != 170 {
		t.Fatalf("expected /docs/p7.md top=170, got %+v", reloaded.ScrollPositions["/docs/p7.md"])
	}
}

func TestSearchH1FrontmatterSkillTitleUtilityExclusionAndRobotsTxt(t *testing.T) {
	rootDir := t.TempDir()
	kbDir := filepath.Join(rootDir, "kb")
	utilDir := filepath.Join(rootDir, "util")
	if err := os.MkdirAll(filepath.Join(kbDir, ".agents", "skills", "policy-decoder"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(utilDir, 0755); err != nil {
		t.Fatal(err)
	}

	oldTS := time.Now().Add(-48 * time.Hour)
	if err := os.WriteFile(filepath.Join(kbDir, "01.md"), []byte("---\ntitle: 宏观周期框架\ntags: [流动性, 美联储]\n---\n\n# 货币体系演进\n\n老文章正文包含关键模型。\n"), 0644); err != nil {
		t.Fatal(err)
	}
	_ = os.Chtimes(filepath.Join(kbDir, "01.md"), oldTS, oldTS)

	skillContent := "---\nname: policy-decoder\ndescription: 公共政策反向工程协议\n---\n\n# Policy Decoder\n\n五步反向工程闭环。\n"
	if err := os.WriteFile(filepath.Join(kbDir, ".agents", "skills", "policy-decoder", "SKILL.md"), []byte(skillContent), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(utilDir, "secret-code.go"), []byte("package main\n// UTILITY_ONLY_TOKEN\n"), 0644); err != nil {
		t.Fatal(err)
	}

	repos := []RepoConfig{
		{ID: "kb", Name: "知识库 (KB)", Path: kbDir, RoutePrefix: "/kb"},
		{ID: "all-code", Name: "代码总览 (Root)", Path: utilDir, RoutePrefix: "/files", Role: "utility"},
	}
	rm := NewRepoManager(repos)
	defer rm.Close()

	// 1. RepoSummary 预计算 SkillCount
	summaries := rm.GetRepoSummaries()
	if summaries[0].SkillCount != 1 {
		t.Fatalf("expected kb SkillCount=1, got %d", summaries[0].SkillCount)
	}

	// 2. SKILL.md 标题语义提取为 policy-decoder 且标注 IsSkill
	skillRes, err := rm.Search("all", "policy-decoder", "title", 10)
	if err != nil || len(skillRes) == 0 {
		t.Fatalf("expected title search for policy-decoder to match, got %+v err=%v", skillRes, err)
	}
	if skillRes[0].Title != "policy-decoder" || !skillRes[0].IsSkill || skillRes[0].SkillName != "policy-decoder" {
		t.Fatalf("expected semantic skill title & IsSkill=true, got %+v", skillRes[0])
	}

	// 3. H1 / Frontmatter title / tags 均可被 title 模式毫秒级命中
	for _, q := range []string{"宏观周期框架", "货币体系演进", "美联储"} {
		res, err := rm.Search("kb", q, "title", 10)
		if err != nil || len(res) == 0 || res[0].Path != "01.md" {
			t.Fatalf("expected title search for %q to match 01.md, got %+v err=%v", q, res, err)
		}
	}

	// 4. repo=all 默认剥离 utility 仓，includeUtility=true 才包含
	defRes, err := rm.Search("all", "UTILITY_ONLY_TOKEN", "content", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(defRes) != 0 {
		t.Fatalf("expected repo=all to exclude utility repo by default, got %+v", defRes)
	}
	withUtilRes, err := rm.SearchWithOptions(context.Background(), "all", "UTILITY_ONLY_TOKEN", "content", 10, true)
	if err != nil || len(withUtilRes) != 1 || withUtilRes[0].RepoID != "all-code" {
		t.Fatalf("expected includeUtility=true to find utility repo match, got %+v err=%v", withUtilRes, err)
	}

	// 5. GET /robots.txt 返回纯文本 Disallow: / 而非 SPA index.html
	app := &App{
		cfg:      &Config{Repositories: repos, Auth: AuthConfig{SessionSecret: "s", PasswordHash: "h"}},
		rm:       rm,
		sessions: NewSessionEpochStore(t.TempDir()),
	}
	h := app.routes()
	wRobots := httptest.NewRecorder()
	h.ServeHTTP(wRobots, httptest.NewRequest(http.MethodGet, "/robots.txt", nil))
	if wRobots.Code != http.StatusOK {
		t.Fatalf("expected 200 for /robots.txt, got %d", wRobots.Code)
	}
	if !strings.Contains(wRobots.Header().Get("Content-Type"), "text/plain") || !strings.Contains(wRobots.Body.String(), "Disallow: /") {
		t.Fatalf("unexpected /robots.txt response: ct=%q body=%q", wRobots.Header().Get("Content-Type"), wRobots.Body.String())
	}
}
