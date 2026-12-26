package main

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

func TestSecurity_AllowAttemptBlocksBurst(t *testing.T) {
	rl := NewRateLimiter()
	for i := 0; i < 10; i++ {
		if !rl.AllowAttempt("198.51.100.10") {
			t.Fatalf("attempt %d should be allowed", i+1)
		}
	}
	if rl.AllowAttempt("198.51.100.10") {
		t.Fatalf("11th attempt within 30s must be blocked before bcrypt")
	}
}

func TestSecurity_ShareRawIsolation(t *testing.T) {
	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "repo")
	stateDir := filepath.Join(tmpDir, "state")

	_ = os.MkdirAll(filepath.Join(repoDir, "pub"), 0755)
	_ = os.MkdirAll(filepath.Join(repoDir, "secret"), 0755)
	_ = os.MkdirAll(filepath.Join(repoDir, "col", "sub", "ch1", "ch2"), 0755)
	_ = os.MkdirAll(filepath.Join(repoDir, "col", "sub", "assets"), 0755)

	_ = os.WriteFile(filepath.Join(repoDir, "pub", "article.md"), []byte("# Public"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "pub", "sibling.md"), []byte("# Sibling Secret"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "pub", "pic.png"), []byte("PNGDATA"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "secret", "private.md"), []byte("# Private Budget"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "secret", "private.png"), []byte("SECRETPNG"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "col", "outside.png"), []byte("OUTSIDE"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "col", "sub", "assets", "ok.png"), []byte("OKPNG"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "col", "sub", "ch1", "ch2", "doc.md"), []byte("# Chapter"), 0644)

	sm := NewShareManager(stateDir)
	defer sm.Close()
	rm := NewRepoManager([]RepoConfig{{
		ID:          "r1",
		Name:        "Repo",
		Path:        repoDir,
		RoutePrefix: "/r1",
	}})
	app := &App{sm: sm, rm: rm}

	docShare, err := sm.CreateShare("r1", "pub/article.md", "Public", 7, "")
	if err != nil {
		t.Fatalf("CreateShare doc failed: %v", err)
	}

	// 1. 允许单篇分享读取同目录图片
	wOK := httptest.NewRecorder()
	app.handleShareRaw(wOK, httptest.NewRequest("GET", "/api/share/raw?id="+docShare.ID+"&file=pic.png", nil))
	if wOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for same-dir png, got %d: %s", wOK.Code, wOK.Body.String())
	}

	// 2. 禁止单篇分享读取同目录其他 .md
	wSib := httptest.NewRecorder()
	app.handleShareRaw(wSib, httptest.NewRequest("GET", "/api/share/raw?id="+docShare.ID+"&file=sibling.md", nil))
	if wSib.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for sibling .md via share raw, got %d", wSib.Code)
	}

	// 3. 禁止单篇分享通过相对路径或仓库根回退读取其他目录隐私文件
	for _, exploit := range []string{"../secret/private.md", "../secret/private.png", "secret/private.md", "secret/private.png"} {
		w := httptest.NewRecorder()
		app.handleShareRaw(w, httptest.NewRequest("GET", "/api/share/raw?id="+docShare.ID+"&file="+exploit, nil))
		if w.Code == http.StatusOK {
			t.Fatalf("SECURITY BREACH: single-doc share leaked %q (200 OK)", exploit)
		}
	}

	// 4. 专栏分享：允许专栏内部相对路径图片，禁止穿透到专栏外或读取 .md
	folderShare, err := sm.CreateShare("r1", "col/sub", "Column", 7, "", "folder")
	if err != nil {
		t.Fatalf("CreateShare folder failed: %v", err)
	}

	wFolderOK := httptest.NewRecorder()
	app.handleShareRaw(wFolderOK, httptest.NewRequest("GET", "/api/share/raw?id="+folderShare.ID+"&subpath=ch1/ch2/doc.md&file=../../assets/ok.png", nil))
	if wFolderOK.Code != http.StatusOK {
		t.Fatalf("expected 200 for intra-folder asset, got %d: %s", wFolderOK.Code, wFolderOK.Body.String())
	}

	wFolderEscape := httptest.NewRecorder()
	app.handleShareRaw(wFolderEscape, httptest.NewRequest("GET", "/api/share/raw?id="+folderShare.ID+"&subpath=ch1/ch2/doc.md&file=../../../outside.png", nil))
	if wFolderEscape.Code != http.StatusForbidden {
		t.Fatalf("SECURITY BREACH: folder share escape returned %d instead of 403", wFolderEscape.Code)
	}

	wFolderMD := httptest.NewRecorder()
	app.handleShareRaw(wFolderMD, httptest.NewRequest("GET", "/api/share/raw?id="+folderShare.ID+"&file=ch1/ch2/doc.md", nil))
	if wFolderMD.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for .md via folder share raw, got %d", wFolderMD.Code)
	}
}

func TestSecurity_SharePasscodeBruteForceAndCacheHeaders(t *testing.T) {
	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "repo")
	stateDir := filepath.Join(tmpDir, "state")
	_ = os.MkdirAll(repoDir, 0755)
	_ = os.WriteFile(filepath.Join(repoDir, "note.md"), []byte("# Secret Note"), 0644)

	sm := NewShareManager(stateDir)
	defer sm.Close()
	rm := NewRepoManager([]RepoConfig{{ID: "r1", Name: "Repo", Path: repoDir, RoutePrefix: "/r1"}})
	app := &App{sm: sm, rm: rm}

	item, err := sm.CreateShare("r1", "note.md", "Secret Note", 7, "9421")
	if err != nil {
		t.Fatalf("CreateShare failed: %v", err)
	}

	// 正确密码响应必须为 private, no-store，禁止 CDN 公共缓存
	reqOK := httptest.NewRequest("GET", "/api/share/content?id="+item.ID, nil)
	reqOK.RemoteAddr = "198.51.100.21:4444"
	reqOK.Header.Set("X-DocLens-Passcode", "9421")
	wOK := httptest.NewRecorder()
	app.handleShareContent(wOK, reqOK)
	if wOK.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid passcode, got %d", wOK.Code)
	}
	if cc := wOK.Header().Get("Cache-Control"); !strings.Contains(cc, "private") || !strings.Contains(cc, "no-store") {
		t.Fatalf("passcode-protected share must use private, no-store Cache-Control, got %q", cc)
	}

	// 连续 5 次错误密码后第 6 次必须返回 429 锁定
	for i := 0; i < 5; i++ {
		req := httptest.NewRequest("GET", "/api/share/content?id="+item.ID+"&passcode=0000", nil)
		req.RemoteAddr = "198.51.100.22:5555"
		w := httptest.NewRecorder()
		app.handleShareContent(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Fatalf("wrong passcode attempt %d expected 401, got %d", i+1, w.Code)
		}
	}
	reqLocked := httptest.NewRequest("GET", "/api/share/content?id="+item.ID+"&passcode=9421", nil)
	reqLocked.RemoteAddr = "198.51.100.22:5555"
	wLocked := httptest.NewRecorder()
	app.handleShareContent(wLocked, reqLocked)
	if wLocked.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 lockout after 5 wrong passcodes, got %d", wLocked.Code)
	}
}

func TestSecurity_RepoSymlinkFallbackEscape(t *testing.T) {
	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "repo")
	outsideFile := filepath.Join(tmpDir, "outside.md")
	_ = os.MkdirAll(filepath.Join(repoDir, "sub"), 0755)
	_ = os.WriteFile(outsideFile, []byte("TOP SECRET"), 0644)

	if err := os.Symlink(outsideFile, filepath.Join(repoDir, "escape.md")); err != nil {
		t.Skipf("symlink unsupported: %v", err)
	}
	_ = os.Symlink(outsideFile, filepath.Join(repoDir, "sub", "README.md"))

	repo := &RepoConfig{ID: "r1", Name: "Repo", Path: repoDir, RoutePrefix: "/r1"}
	rm := NewRepoManager([]RepoConfig{*repo})

	if _, err := rm.GetCachedFile(repo, "escape"); err == nil {
		t.Fatalf("expected .md fallback symlink escape to be blocked")
	}
	if _, err := rm.GetCachedFile(repo, "sub"); err == nil {
		t.Fatalf("expected directory README.md symlink escape to be blocked")
	}
}

func TestSearch_UnicodeSnippetNoPanicAndMultiRepo(t *testing.T) {
	// 1. Unicode 大小写字节长度不一致（土耳其语 İ = 2 bytes -> i+combining = 3 bytes）不应 Panic
	line := strings.Repeat("İ", 50) + " TARGET_KEYWORD " + strings.Repeat("K", 30)
	snippet := makeSnippet(line, "target_keyword", 40)
	if !strings.Contains(strings.ToLower(snippet), "target_keyword") {
		t.Fatalf("expected snippet to contain target_keyword, got %q", snippet)
	}

	// 2. 多仓库搜索不应被字典序靠前仓库的旧文章截断饿死新文章
	tmpDir := t.TempDir()
	repoA := filepath.Join(tmpDir, "a_old")
	repoZ := filepath.Join(tmpDir, "z_new")
	_ = os.MkdirAll(repoA, 0755)
	_ = os.MkdirAll(repoZ, 0755)

	oldTime := time.Now().Add(-48 * time.Hour)
	for i := 0; i < 40; i++ {
		p := filepath.Join(repoA, fmt.Sprintf("old_%02d.md", i))
		_ = os.WriteFile(p, []byte("普通正文包含 magicneedle 关键词\n"), 0644)
		_ = os.Chtimes(p, oldTime, oldTime)
	}
	newPath := filepath.Join(repoZ, "latest_magicneedle.md")
	_ = os.WriteFile(newPath, []byte("# MagicNeedle 核心架构\n最新文档包含 magicneedle\n"), 0644)

	rm := NewRepoManager([]RepoConfig{
		{ID: "a_old", Name: "Old", Path: repoA, RoutePrefix: "/old"},
		{ID: "z_new", Name: "New", Path: repoZ, RoutePrefix: "/new"},
	})
	results, err := rm.Search("all", "magicneedle", "content", 10)
	if err != nil {
		t.Fatalf("Search failed: %v", err)
	}
	if len(results) == 0 || results[0].RepoID != "z_new" {
		t.Fatalf("expected newest title-matching doc from z_new first, got: %+v", results)
	}
}

func TestNaturalLess_UTF8(t *testing.T) {
	if !naturalLess("2-测试.md", "10-测试.md") {
		t.Fatalf("expected 2-测试.md < 10-测试.md")
	}
	if !naturalLess("Äpfel", "Öl") {
		t.Fatalf("expected UTF-8 Äpfel < Öl")
	}
}

func TestGzipMiddleware_VaryAndEmptyBody(t *testing.T) {
	app := &App{}
	h := app.gzipMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/empty" {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		_, _ = w.Write([]byte("hello compressed world"))
	}))

	// 1. 空响应体 405 不应带 Content-Encoding: gzip
	reqEmpty := httptest.NewRequest("POST", "/empty", nil)
	reqEmpty.Header.Set("Accept-Encoding", "gzip")
	wEmpty := httptest.NewRecorder()
	h.ServeHTTP(wEmpty, reqEmpty)
	if wEmpty.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405, got %d", wEmpty.Code)
	}
	if ce := wEmpty.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("empty body response must not have Content-Encoding, got %q", ce)
	}
	if !strings.Contains(wEmpty.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("expected Vary: Accept-Encoding header")
	}

	// 2. /raw/ 必须跳过 gzip
	reqRaw := httptest.NewRequest("GET", "/raw/test/a.html", nil)
	reqRaw.Header.Set("Accept-Encoding", "gzip")
	wRaw := httptest.NewRecorder()
	h.ServeHTTP(wRaw, reqRaw)
	if ce := wRaw.Header().Get("Content-Encoding"); ce != "" {
		t.Fatalf("/raw/ must skip gzip, got Content-Encoding=%q", ce)
	}
}

func TestVersionedIndexHTML(t *testing.T) {
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	out, appVersion, err := buildVersionedIndexHTML(webFS)
	if err != nil {
		t.Fatal(err)
	}
	if len(appVersion) < 8 {
		t.Fatalf("expected non-empty appVersion hash, got %q", appVersion)
	}
	html := string(out)
	for _, prefix := range []string{
		`/css/bundle.css?v=`,
		`/js/theme-boot.js?v=`,
		`/js/i18n.js?v=`,
		`/js/app.js?v=`,
		`/manifest.webmanifest?v=`,
		`<script type="importmap">`,
		`<link rel="modulepreload" href="/js/modules/sanitize.js?v=`,
	} {
		if !strings.Contains(html, prefix) {
			t.Fatalf("expected versioned asset/importmap entry containing %s", prefix)
		}
	}
	if strings.Contains(html, `/css/01-base-header.css`) || strings.Contains(html, `/css/09-pwa-wco.css`) {
		t.Fatalf("expected individual bundled CSS links to be collapsed into /css/bundle.css")
	}
	if strings.Contains(html, "__DOCLENS_VERSION__") || strings.Contains(html, "__DOCLENS_IMPORTMAP__") {
		t.Fatalf("expected placeholders to be replaced in index.html")
	}
	if !strings.Contains(html, `content="`+appVersion+`"`) {
		t.Fatalf("expected index.html meta doclens-version to match %s", appVersion)
	}
	if strings.Contains(html, "20261104_2152") || strings.Contains(html, "20261110_2") {
		t.Fatalf("expected stale hardcoded query dates to be replaced by content hashes")
	}
}

func TestCSSBundleAndBootstrapAuth(t *testing.T) {
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := buildWebAssetBundle(webFS)
	if err != nil {
		t.Fatal(err)
	}
	cssHash := bundle.hashes["/css/bundle.css"]
	if cssHash == "" || len(bundle.cssBundle) == 0 {
		t.Fatalf("expected non-empty CSS bundle and hash")
	}

	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "notes")
	_ = os.MkdirAll(repoDir, 0755)
	_ = os.WriteFile(filepath.Join(repoDir, "hello.md"), []byte("# Hello\nWorld\n"), 0644)

	cfg := &Config{
		StateDir: tmpDir,
		Auth:     AuthConfig{SessionSecret: "boot_test_secret_1234567890abcdef"},
		Repositories: []RepoConfig{
			{ID: "notes", Name: "Notes", Path: repoDir, RoutePrefix: "/notes"},
		},
	}
	app := &App{
		cfg: cfg,
		rm:  NewRepoManager(cfg.Repositories),
		us:  NewUserStateManager(tmpDir),
	}
	defer app.rm.Close()
	h := app.routes()

	// 1. /css/bundle.css?v=<hash> returns valid single-gzipped immutable CSS
	req := httptest.NewRequest("GET", "/css/bundle.css?v="+cssHash, nil)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 for css bundle, got %d", w.Code)
	}
	if cc := w.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Fatalf("expected immutable Cache-Control on versioned css bundle, got %q", cc)
	}
	if ce := w.Header().Get("Content-Encoding"); ce != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", ce)
	}
	gr, err := gzip.NewReader(bytes.NewReader(w.Body.Bytes()))
	if err != nil {
		t.Fatalf("css bundle response is not valid single gzip stream: %v", err)
	}
	bodyBytes, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil {
		t.Fatalf("failed decompressing css bundle: %v", err)
	}
	cssText := string(bodyBytes)
	if !strings.HasPrefix(cssText, "@layer vendor, base, layout, components, responsive, features, overrides;") {
		t.Fatalf("css bundle must keep canonical @layer declaration on line 1, got: %.120s", cssText)
	}
	if !strings.Contains(cssText, "01-base-header.css") && !strings.Contains(cssText, ".header") {
		t.Fatalf("css bundle missing base header styles")
	}
	if !strings.Contains(cssText, "16-excerpts.css") {
		t.Fatalf("css bundle missing 16-excerpts.css")
	}

	// 2. ETag 304 check
	req304 := httptest.NewRequest("GET", "/css/bundle.css?v="+cssHash, nil)
	req304.Header.Set("If-None-Match", w.Header().Get("ETag"))
	w304 := httptest.NewRecorder()
	h.ServeHTTP(w304, req304)
	if w304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching bundle ETag, got %d", w304.Code)
	}

	// 3. /api/auth/me?bootstrap=1&recent=1 unauthenticated must NOT leak data
	wUnauth := httptest.NewRecorder()
	h.ServeHTTP(wUnauth, httptest.NewRequest("GET", "/api/auth/me?bootstrap=1&recent=1", nil))
	var unauthPayload map[string]any
	if err := json.Unmarshal(wUnauth.Body.Bytes(), &unauthPayload); err != nil {
		t.Fatalf("unauth /api/auth/me invalid json: %v", err)
	}
	if unauthPayload["authenticated"] != false || unauthPayload["repos"] != nil || unauthPayload["user_state"] != nil || unauthPayload["global_recent"] != nil {
		t.Fatalf("unauthenticated bootstrap leaked private fields: %+v", unauthPayload)
	}

	// 4. /api/auth/me?bootstrap=1&recent=1 authenticated returns repos, user_state, global_recent
	tok, err := CreateSessionToken(app.sessionSigningKey(), 1)
	if err != nil {
		t.Fatal(err)
	}
	reqAuth := httptest.NewRequest("GET", "/api/auth/me?bootstrap=1&recent=1", nil)
	reqAuth.AddCookie(&http.Cookie{Name: "doc_lens_session", Value: tok})
	wAuth := httptest.NewRecorder()
	h.ServeHTTP(wAuth, reqAuth)
	var authPayload map[string]any
	if err := json.Unmarshal(wAuth.Body.Bytes(), &authPayload); err != nil {
		t.Fatalf("auth /api/auth/me invalid json: %v", err)
	}
	if authPayload["authenticated"] != true || authPayload["repos"] == nil || authPayload["user_state"] == nil || authPayload["global_recent"] == nil {
		t.Fatalf("authenticated bootstrap missing expected fields: %+v", authPayload)
	}
}

func TestPWA_ManifestServiceWorkerAndVersionAPI(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := &Config{
		StateDir: tmpDir,
		Auth:     AuthConfig{SessionSecret: "pwa_test_secret_1234567890abcdef"},
	}
	app := &App{cfg: cfg}
	h := app.routes()

	// 1. /api/version 返回非空指纹且严禁缓存
	wVer := httptest.NewRecorder()
	h.ServeHTTP(wVer, httptest.NewRequest("GET", "/api/version", nil))
	if wVer.Code != http.StatusOK {
		t.Fatalf("expected 200 for /api/version, got %d", wVer.Code)
	}
	if !strings.Contains(wVer.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("expected no-store Cache-Control on /api/version, got %q", wVer.Header().Get("Cache-Control"))
	}
	var verResp struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(wVer.Body.Bytes(), &verResp); err != nil || verResp.Version == "" {
		t.Fatalf("invalid /api/version response: %s", wVer.Body.String())
	}

	// 2. /sw.js 注入一致的版本号，强制 no-store 与 Service-Worker-Allowed: /
	wSW := httptest.NewRecorder()
	h.ServeHTTP(wSW, httptest.NewRequest("GET", "/sw.js", nil))
	if wSW.Code != http.StatusOK {
		t.Fatalf("expected 200 for /sw.js, got %d", wSW.Code)
	}
	if wSW.Header().Get("Service-Worker-Allowed") != "/" {
		t.Fatalf("expected Service-Worker-Allowed: /, got %q", wSW.Header().Get("Service-Worker-Allowed"))
	}
	if !strings.Contains(wSW.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("expected no-store on /sw.js, got %q", wSW.Header().Get("Cache-Control"))
	}
	swBody := wSW.Body.String()
	if strings.Contains(swBody, "__DOCLENS_VERSION__") || !strings.Contains(swBody, verResp.Version) {
		t.Fatalf("expected /sw.js to embed exact build version %s", verResp.Version)
	}

	// 3. /manifest.webmanifest 可解析且指向真实 PNG 图标
	wMan := httptest.NewRecorder()
	h.ServeHTTP(wMan, httptest.NewRequest("GET", "/manifest.webmanifest", nil))
	if wMan.Code != http.StatusOK {
		t.Fatalf("expected 200 for /manifest.webmanifest, got %d", wMan.Code)
	}
	var manifest struct {
		Display         string   `json:"display"`
		DisplayOverride []string `json:"display_override"`
		LaunchHandler   struct {
			ClientMode []string `json:"client_mode"`
		} `json:"launch_handler"`
		Icons []struct {
			Src string `json:"src"`
		} `json:"icons"`
		ShareTarget struct {
			Action string `json:"action"`
		} `json:"share_target"`
	}
	if err := json.Unmarshal(wMan.Body.Bytes(), &manifest); err != nil {
		t.Fatalf("manifest json invalid: %v", err)
	}
	if manifest.Display != "standalone" || len(manifest.DisplayOverride) == 0 || manifest.DisplayOverride[0] != "window-controls-overlay" || len(manifest.LaunchHandler.ClientMode) == 0 || manifest.LaunchHandler.ClientMode[0] != "navigate-existing" || len(manifest.Icons) < 3 || manifest.ShareTarget.Action == "" {
		t.Fatalf("unexpected manifest content: %+v", manifest)
	}
	for _, ic := range manifest.Icons {
		if !strings.Contains(ic.Src, "?v=") {
			t.Fatalf("manifest icon %q must carry ?v= content hash to bust browser/CDN cache", ic.Src)
		}
		wVerIcon := httptest.NewRecorder()
		h.ServeHTTP(wVerIcon, httptest.NewRequest("GET", ic.Src, nil))
		if wVerIcon.Code != http.StatusOK {
			t.Fatalf("expected 200 for versioned icon %s, got %d", ic.Src, wVerIcon.Code)
		}
		if !strings.Contains(wVerIcon.Header().Get("Cache-Control"), "immutable") {
			t.Fatalf("expected immutable Cache-Control for versioned icon %s, got %q", ic.Src, wVerIcon.Header().Get("Cache-Control"))
		}
	}

	// 4. iOS apple-touch-icon.png 必须为真实 PNG 文件，且无 ?v= 时禁止下发 7 天陈旧强缓存
	wIcon := httptest.NewRecorder()
	h.ServeHTTP(wIcon, httptest.NewRequest("GET", "/icons/apple-touch-icon.png", nil))
	if wIcon.Code != http.StatusOK {
		t.Fatalf("expected 200 for apple-touch-icon.png, got %d", wIcon.Code)
	}
	if !strings.Contains(wIcon.Header().Get("Cache-Control"), "no-cache") {
		t.Fatalf("expected no-cache for unversioned /icons/apple-touch-icon.png, got %q", wIcon.Header().Get("Cache-Control"))
	}
	iconBytes := wIcon.Body.Bytes()
	if len(iconBytes) < 8 || string(iconBytes[:4]) != "\x89PNG" {
		t.Fatalf("apple-touch-icon.png is not a valid PNG")
	}

	// 5. 已下线的 /api/tasks、/api/diagram/d2 与 /api/doc/* 必须返回 JSON 404（且 /api/auth/me 不再暴露 ai_enabled）
	for _, retired := range []string{"/api/tasks", "/api/diagram/d2", "/api/doc/history", "/api/doc/diff"} {
		wRetired := httptest.NewRecorder()
		h.ServeHTTP(wRetired, httptest.NewRequest("POST", retired, strings.NewReader(`{}`)))
		if wRetired.Code != http.StatusNotFound {
			t.Fatalf("expected 404 for retired %s, got %d", retired, wRetired.Code)
		}
	}
	wAuthMe := httptest.NewRecorder()
	h.ServeHTTP(wAuthMe, httptest.NewRequest("GET", "/api/auth/me", nil))
	if strings.Contains(wAuthMe.Body.String(), "ai_enabled") {
		t.Fatalf("/api/auth/me should no longer expose ai_enabled: %s", wAuthMe.Body.String())
	}
}

func TestRepoManager_DocCacheByteBudget(t *testing.T) {
	tmpDir := t.TempDir()
	repo := &RepoConfig{ID: "big", Name: "Big", Path: tmpDir, RoutePrefix: "/big"}
	// 写入 25 个 2MB 文档（总大小 50MB，含 JSONBytes 双份约 100MB > 64MB 上限）
	payload := strings.Repeat("a", 2*1024*1024)
	for i := 0; i < 25; i++ {
		_ = os.WriteFile(filepath.Join(tmpDir, fmt.Sprintf("f_%02d.md", i)), []byte(payload), 0644)
	}
	rm := NewRepoManager([]RepoConfig{*repo})
	for i := 0; i < 25; i++ {
		if _, err := rm.GetCachedFile(repo, fmt.Sprintf("f_%02d.md", i)); err != nil {
			t.Fatalf("GetCachedFile %d failed: %v", i, err)
		}
	}
	rm.cacheMu.RLock()
	used := rm.docCacheBytes
	rm.cacheMu.RUnlock()
	if used > maxDocCacheBytes {
		t.Fatalf("expected docCacheBytes <= %d, got %d", maxDocCacheBytes, used)
	}
	rm.InvalidateCache("big")
	rm.cacheMu.RLock()
	after := rm.docCacheBytes
	rm.cacheMu.RUnlock()
	if after != 0 {
		t.Fatalf("expected docCacheBytes=0 after InvalidateCache, got %d", after)
	}
}

func TestSecurity_SearchBlocksSymlinkEscapeAndDedupesRepos(t *testing.T) {
	tmpDir := t.TempDir()
	parentDir := filepath.Join(tmpDir, "workspace")
	subRepoDir := filepath.Join(parentDir, "sub")
	outsideFile := filepath.Join(tmpDir, "secret_outside.md")
	_ = os.MkdirAll(subRepoDir, 0755)
	_ = os.WriteFile(outsideFile, []byte("# Top Secret\nUNIQUE_OUTSIDE_SYMLINK_MARKER\n"), 0644)
	_ = os.WriteFile(filepath.Join(subRepoDir, "shared.md"), []byte("# Shared\nUNIQUE_DEDUP_MARKER\n"), 0644)

	if err := os.Symlink(outsideFile, filepath.Join(subRepoDir, "leak.md")); err != nil {
		t.Skipf("symlink unsupported: %v", err)
	}

	rm := NewRepoManager([]RepoConfig{
		{ID: "sub", Name: "Sub Repo", Path: subRepoDir, RoutePrefix: "/sub"},
		{ID: "all", Name: "All Workspace", Path: parentDir, RoutePrefix: "/all"},
	})

	// 1. 全文检索绝不可跟随软链泄露仓库外内容
	leakResults, err := rm.Search("all", "UNIQUE_OUTSIDE_SYMLINK_MARKER", "content", 20)
	if err != nil {
		t.Fatalf("Search failed: %v", err)
	}
	if len(leakResults) != 0 {
		t.Fatalf("SECURITY BREACH: search leaked symlinked outside file: %+v", leakResults)
	}

	// 2. 重叠仓库全库搜索必须按物理路径去重，且优先保留专属业务仓库
	dedupResults, err := rm.Search("all", "UNIQUE_DEDUP_MARKER", "content", 20)
	if err != nil {
		t.Fatalf("Search dedup failed: %v", err)
	}
	if len(dedupResults) != 1 || dedupResults[0].RepoID != "sub" {
		t.Fatalf("expected single deduplicated hit from 'sub', got %+v", dedupResults)
	}
}

func TestSecurity_ShareUnlockCookieAndLogRedaction(t *testing.T) {
	tmpDir := t.TempDir()
	repoDir := filepath.Join(tmpDir, "repo")
	stateDir := filepath.Join(tmpDir, "state")
	_ = os.MkdirAll(filepath.Join(repoDir, "pub"), 0755)
	_ = os.WriteFile(filepath.Join(repoDir, "pub", "doc.md"), []byte("# Protected"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "pub", "img.png"), []byte("PNG_OK"), 0644)

	sm := NewShareManager(stateDir)
	defer sm.Close()
	rm := NewRepoManager([]RepoConfig{{ID: "r1", Name: "Repo", Path: repoDir, RoutePrefix: "/r1"}})
	cfg := &Config{
		StateDir: stateDir,
		Auth:     AuthConfig{SessionSecret: "share_cookie_secret_32_bytes_123456"},
	}
	app := &App{cfg: cfg, sm: sm, rm: rm}

	item, err := sm.CreateShare("r1", "pub/doc.md", "Protected", 7, "7391")
	if err != nil {
		t.Fatal(err)
	}

	// 1. 通过 X-DocLens-Passcode 解锁，签发限域 HttpOnly Cookie
	reqUnlock := httptest.NewRequest("GET", "/api/share/content?id="+item.ID, nil)
	reqUnlock.RemoteAddr = "198.51.100.88:1234"
	reqUnlock.Header.Set("X-DocLens-Passcode", "7391")
	wUnlock := httptest.NewRecorder()
	app.handleShareContent(wUnlock, reqUnlock)
	if wUnlock.Code != http.StatusOK {
		t.Fatalf("expected 200 on unlock, got %d", wUnlock.Code)
	}
	var unlockCookie *http.Cookie
	for _, c := range wUnlock.Result().Cookies() {
		if c.Name == shareCookieName(item.ID) {
			unlockCookie = c
		}
	}
	if unlockCookie == nil || !unlockCookie.HttpOnly || unlockCookie.Path != "/api/share/" {
		t.Fatalf("expected scoped HttpOnly share unlock cookie, got %+v", unlockCookie)
	}

	// 2. 后续图片直读仅凭 Cookie 即可放行，URL 不含明文 passcode
	reqImg := httptest.NewRequest("GET", "/api/share/raw?id="+item.ID+"&file=img.png", nil)
	reqImg.RemoteAddr = "198.51.100.88:1234"
	reqImg.AddCookie(unlockCookie)
	wImg := httptest.NewRecorder()
	app.handleShareRaw(wImg, reqImg)
	if wImg.Code != http.StatusOK {
		t.Fatalf("expected 200 for image with share unlock cookie, got %d: %s", wImg.Code, wImg.Body.String())
	}

	// 3. 更改提取码后，旧 Cookie 自动失效
	newPass := "8888"
	if _, err := sm.UpdateShare(item.ID, nil, &newPass, nil); err != nil {
		t.Fatal(err)
	}
	reqStale := httptest.NewRequest("GET", "/api/share/raw?id="+item.ID+"&file=img.png", nil)
	reqStale.RemoteAddr = "198.51.100.89:1234"
	reqStale.AddCookie(unlockCookie)
	wStale := httptest.NewRecorder()
	app.handleShareRaw(wStale, reqStale)
	if wStale.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after share passcode rotation, got %d", wStale.Code)
	}

	// 4. 日志脱敏校验：绝不落盘明文 passcode / pwd
	u, _ := url.Parse("/api/share/content?id=abc123&passcode=7391&pwd=secret&subpath=a.md")
	redacted := redactSensitiveURI(u)
	if strings.Contains(redacted, "7391") || strings.Contains(redacted, "secret") {
		t.Fatalf("redactSensitiveURI leaked secret: %s", redacted)
	}
}

func TestSecurity_LoginNoPlaintextTokenAndPostOnlyLogout(t *testing.T) {
	tmpDir := t.TempDir()
	hash, _ := bcrypt.GenerateFromPassword([]byte("s3cr3tPass!"), bcrypt.MinCost)
	cfg := &Config{
		StateDir: tmpDir,
		Auth: AuthConfig{
			PasswordHash:  string(hash),
			SessionSecret: "login_test_secret_32_bytes_abcdef12",
			SessionDays:   30,
		},
	}
	app := &App{cfg: cfg}
	h := app.routes()

	// 1. 登录响应体不可包含明文 token
	reqLogin := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"password":"s3cr3tPass!"}`))
	reqLogin.RemoteAddr = "198.51.100.77:9999"
	wLogin := httptest.NewRecorder()
	h.ServeHTTP(wLogin, reqLogin)
	if wLogin.Code != http.StatusOK {
		t.Fatalf("expected 200 on valid login, got %d: %s", wLogin.Code, wLogin.Body.String())
	}
	var loginBody map[string]any
	if err := json.Unmarshal(wLogin.Body.Bytes(), &loginBody); err != nil {
		t.Fatal(err)
	}
	if _, leaked := loginBody["token"]; leaked {
		t.Fatalf("SECURITY BREACH: login JSON response must not expose plaintext token")
	}

	// 2. 登出接口必须拒绝 GET（防 CSRF），允许 POST
	wGetLogout := httptest.NewRecorder()
	h.ServeHTTP(wGetLogout, httptest.NewRequest("GET", "/api/auth/logout", nil))
	if wGetLogout.Code != http.StatusMethodNotAllowed {
		t.Fatalf("expected 405 for GET /api/auth/logout, got %d", wGetLogout.Code)
	}
	wPostLogout := httptest.NewRecorder()
	h.ServeHTTP(wPostLogout, httptest.NewRequest("POST", "/api/auth/logout", nil))
	if wPostLogout.Code != http.StatusOK {
		t.Fatalf("expected 200 for POST /api/auth/logout, got %d", wPostLogout.Code)
	}
}

func TestSecurity_SPACSPAndImmutableVersionedAssets(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := &Config{
		StateDir: tmpDir,
		Auth:     AuthConfig{SessionSecret: "csp_test_secret_32_bytes_123456789"},
	}
	app := &App{cfg: cfg}
	h := app.routes()

	// 1. 首页必须带严格 CSP（script-src 不含 unsafe-inline）与 ETag 304 协商
	wIdx := httptest.NewRecorder()
	h.ServeHTTP(wIdx, httptest.NewRequest("GET", "/", nil))
	if wIdx.Code != http.StatusOK {
		t.Fatalf("expected 200 for /, got %d", wIdx.Code)
	}
	csp := wIdx.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "script-src 'self'") || strings.Contains(strings.Split(csp, ";")[1], "unsafe-inline") {
		t.Fatalf("unexpected SPA CSP script-src: %q", csp)
	}
	etag := wIdx.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag on index.html")
	}
	req304 := httptest.NewRequest("GET", "/", nil)
	req304.Header.Set("If-None-Match", etag)
	w304 := httptest.NewRecorder()
	h.ServeHTTP(w304, req304)
	if w304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 for matching index ETag, got %d", w304.Code)
	}

	// 2. 匹配哈希的 ?v= 模块资源返回 immutable，错误哈希不返回 immutable
	reApp := regexp.MustCompile(`/js/app\.js\?v=([0-9a-f]+)`)
	m := reApp.FindStringSubmatch(wIdx.Body.String())
	if len(m) != 2 {
		t.Fatalf("expected versioned /js/app.js?v=... in index.html")
	}
	wImm := httptest.NewRecorder()
	h.ServeHTTP(wImm, httptest.NewRequest("GET", "/js/app.js?v="+m[1], nil))
	if !strings.Contains(wImm.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control for exact hash asset, got %q", wImm.Header().Get("Cache-Control"))
	}
	wBadVer := httptest.NewRecorder()
	h.ServeHTTP(wBadVer, httptest.NewRequest("GET", "/js/app.js?v=00000000", nil))
	if strings.Contains(wBadVer.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("mismatched ?v= hash must not get immutable Cache-Control, got %q", wBadVer.Header().Get("Cache-Control"))
	}

	// 3. 音频 URL 特殊字符编码与 SaveConfig 不持久化明文初始密码
	audioURL := buildAudioStreamURL("r1", "C++/Q&A #1 100%.md", "zh-CN-YunyangNeural", 0)
	if strings.Contains(audioURL, "#1") || strings.Contains(audioURL, "Q&A") {
		t.Fatalf("buildAudioStreamURL failed to escape special chars: %s", audioURL)
	}
	cfgPath := filepath.Join(tmpDir, "saved_config.yaml")
	if err := SaveConfig(cfgPath, &Config{
		Port: 18086,
		Auth: AuthConfig{PasswordHash: "$2a$10$hash", InitialPass: "plaintext_should_not_persist", SessionSecret: "sec"},
	}); err != nil {
		t.Fatal(err)
	}
	rawCfg, _ := os.ReadFile(cfgPath)
	if strings.Contains(string(rawCfg), "plaintext_should_not_persist") {
		t.Fatalf("SaveConfig persisted plaintext initial_password to disk")
	}
}

func TestMobilePWA_PrecompressedAssetsAndLeanPrecache(t *testing.T) {
	webFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := buildWebAssetBundle(webFS)
	if err != nil {
		t.Fatal(err)
	}

	// 1. Precompressed gzip cache must cover core JS assets and decompress identically
	appPre, ok := bundle.precompressed["/js/app.js"]
	if !ok || len(appPre.gz) == 0 || len(appPre.raw) == 0 {
		t.Fatalf("expected /js/app.js to be precompressed at startup")
	}
	gr, err := gzip.NewReader(bytes.NewReader(appPre.gz))
	if err != nil {
		t.Fatalf("invalid precompressed gzip for /js/app.js: %v", err)
	}
	decomp, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil || !bytes.Equal(decomp, appPre.raw) {
		t.Fatalf("precompressed /js/app.js roundtrip mismatch: err=%v", err)
	}

	// 2. index.html must expose hashes for all lazy vendor bundles and drop blocking script tags
	htmlStr := string(bundle.indexHTML)
	metaRe := regexp.MustCompile(`<meta name="doclens-asset-hashes" content="([^"]+)"`)
	metaM := metaRe.FindStringSubmatch(htmlStr)
	if len(metaM) != 2 {
		t.Fatalf("expected doclens-asset-hashes meta tag in index.html")
	}
	var lazyMap map[string]string
	if err := json.Unmarshal([]byte(html.UnescapeString(metaM[1])), &lazyMap); err != nil {
		t.Fatalf("invalid doclens-asset-hashes json: %v", err)
	}
	for _, lazyPath := range []string{
		"/js/markdown-it.min.js",
		"/js/markdown-it-task-lists.min.js",
		"/js/purify.min.js",
		"/js/prism.min.js",
		"/js/panzoom.min.js",
	} {
		if lazyMap[lazyPath] == "" {
			t.Fatalf("expected lazy asset hash for %s in doclens-asset-hashes meta", lazyPath)
		}
		if strings.Contains(htmlStr, `src="`+lazyPath) {
			t.Fatalf("expected %s to be lazy-loaded rather than eagerly linked in index.html", lazyPath)
		}
	}

	// 3. SW PRECACHE_SHELL must stay lean: exclude i18n-en, lazy vendors, and non-startup modules
	swStr := string(bundle.swJS)
	precacheRe := regexp.MustCompile(`const PRECACHE_SHELL = (\[[^\]]*\]);`)
	preM := precacheRe.FindStringSubmatch(swStr)
	if len(preM) != 2 {
		t.Fatalf("expected PRECACHE_SHELL JSON array in sw.js")
	}
	var precache []string
	if err := json.Unmarshal([]byte(preM[1]), &precache); err != nil {
		t.Fatalf("invalid PRECACHE_SHELL JSON: %v", err)
	}
	if len(precache) > 40 {
		t.Fatalf("PRECACHE_SHELL grew too large (%d URLs, expected <= 40)", len(precache))
	}
	precacheJoined := strings.Join(precache, "\n")
	for _, excluded := range []string{
		"/js/i18n-en.js",
		"/js/i18n-en-extra.js",
		"/js/markdown-it.min.js",
		"/js/prism.min.js",
		"/js/panzoom.min.js",
		"/js/modules/excerpts-ui.js",
		"/js/modules/mermaid.js",
		"/js/modules/mindmap.js",
		"/js/modules/share-reader.js",
		"/js/modules/audio.js",
		"/js/modules/dashboard.js",
		"/js/modules/search.js",
	} {
		if strings.Contains(precacheJoined, excluded) {
			t.Fatalf("PRECACHE_SHELL must exclude non-startup/lazy asset %s", excluded)
		}
	}
	for _, required := range []string{"/js/app.js?v=", "/css/bundle.css?v=", "/js/modules/fab.js?v="} {
		if !strings.Contains(precacheJoined, required) {
			t.Fatalf("PRECACHE_SHELL must retain core startup shell asset %s", required)
		}
	}

	// 4. HTTP serving path returns valid single-gzipped precompressed JS with immutable Cache-Control
	tmpDir := t.TempDir()
	app := &App{cfg: &Config{StateDir: tmpDir, Auth: AuthConfig{SessionSecret: "precomp_secret_1234567890abcdef"}}}
	h := app.routes()
	appHash := bundle.hashes["/js/app.js"]
	req := httptest.NewRequest("GET", "/js/app.js?v="+appHash, nil)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != http.StatusOK || w.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("unexpected precompressed response: code=%d ce=%q cc=%q", w.Code, w.Header().Get("Content-Encoding"), w.Header().Get("Cache-Control"))
	}
	grHTTP, err := gzip.NewReader(bytes.NewReader(w.Body.Bytes()))
	if err != nil {
		t.Fatalf("HTTP precompressed response is not valid gzip: %v", err)
	}
	httpBody, err := io.ReadAll(grHTTP)
	_ = grHTTP.Close()
	if err != nil || !bytes.Equal(httpBody, appPre.raw) {
		t.Fatalf("HTTP precompressed body mismatch: err=%v", err)
	}
}
