package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuildStaticPagesSingleBookEndToEnd(t *testing.T) {
	tmpRoot := t.TempDir()
	bookDir := filepath.Join(tmpRoot, "my-book")
	secretOutside := filepath.Join(tmpRoot, "outside-secret.md")
	if err := os.WriteFile(secretOutside, []byte("# TOP SECRET"), 0600); err != nil {
		t.Fatalf("write secret failed: %v", err)
	}

	if err := os.MkdirAll(filepath.Join(bookDir, "ch1"), 0755); err != nil {
		t.Fatalf("mkdir ch1 failed: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(bookDir, "assets"), 0755); err != nil {
		t.Fatalf("mkdir assets failed: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(bookDir, ".hidden"), 0755); err != nil {
		t.Fatalf("mkdir .hidden failed: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(bookDir, ".agents", "skills", "internal"), 0755); err != nil {
		t.Fatalf("mkdir .agents failed: %v", err)
	}

	mdContent := "---\ntitle: 第一章 零后端架构\nsummary: 测试静态书导出与中文 OG 摘要提取。\n---\n\n# 第一章 零后端架构\n\n正文包含关键字 **CloudflarePagesZeroBackend** 与图片 ![diagram](../assets/pic.png)。\n"
	if err := os.WriteFile(filepath.Join(bookDir, "ch1", "01-intro.md"), []byte(mdContent), 0644); err != nil {
		t.Fatalf("write md failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, "README.md"), []byte("# 书本首页\n\n欢迎阅读。"), 0644); err != nil {
		t.Fatalf("write README failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, "assets", "pic.png"), []byte{0x89, 'P', 'N', 'G'}, 0644); err != nil {
		t.Fatalf("write png failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, "assets", "widget.html"), []byte("<h1>Widget</h1>"), 0644); err != nil {
		t.Fatalf("write html failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, ".hidden", "leak.md"), []byte("must not leak"), 0644); err != nil {
		t.Fatalf("write hidden failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, ".agents", "skills", "internal", "SKILL.md"), []byte("# Internal Skill"), 0644); err != nil {
		t.Fatalf("write agent skill failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, ".agents", "skills", "internal", "asset.png"), []byte{0x89, 'P', 'N', 'G'}, 0644); err != nil {
		t.Fatalf("write agent asset failed: %v", err)
	}
	// 创建越界软链，确认导出器严格拒绝穿透
	_ = os.Symlink(secretOutside, filepath.Join(bookDir, "leak-symlink.md"))

	outDir := filepath.Join(tmpRoot, "dist-pages")
	report, err := BuildStaticPages(BuildPagesOptions{
		Dir:         bookDir,
		OutDir:      outDir,
		Title:       "实战架构手册",
		Subtitle:    "零后端在线书测试",
		RoutePrefix: "/book",
		SiteURL:     "https://book.example.com",
	})
	if err != nil {
		t.Fatalf("BuildStaticPages failed: %v", err)
	}

	if !report.SingleBook {
		t.Fatalf("expected SingleBook=true")
	}
	if report.Docs < 3 {
		t.Fatalf("expected >=3 docs (README.md, ch1/01-intro.md, assets/widget.html), got %d", report.Docs)
	}
	if report.RawFiles < 2 {
		t.Fatalf("expected >=2 raw assets (pic.png, widget.html), got %d", report.RawFiles)
	}
	if report.OGPages < 2 {
		t.Fatalf("expected >=2 OG pages, got %d", report.OGPages)
	}

	// 1. 验证 index.html 与 sw.js 占位符全部替换完毕且带有静态模式 meta
	indexBytes, err := os.ReadFile(filepath.Join(outDir, "index.html"))
	if err != nil {
		t.Fatalf("read index.html: %v", err)
	}
	indexStr := string(indexBytes)
	if !strings.Contains(indexStr, `<meta name="doclens-mode" content="static">`) {
		t.Fatalf("index.html missing doclens-mode=static meta")
	}
	if strings.Contains(indexStr, "__DOCLENS_VERSION__") || strings.Contains(indexStr, "<!--__DOCLENS_IMPORTMAP__-->") {
		t.Fatalf("index.html still contains unresolved placeholders")
	}
	if !strings.Contains(indexStr, "<title>实战架构手册</title>") {
		t.Fatalf("index.html title was not customized: %s", indexStr[:min(400, len(indexStr))])
	}

	swBytes, err := os.ReadFile(filepath.Join(outDir, "sw.js"))
	if err != nil {
		t.Fatalf("read sw.js: %v", err)
	}
	if strings.Contains(string(swBytes), "__DOCLENS_VERSION__") || strings.Contains(string(swBytes), "__DOCLENS_PRECACHE_SHELL__") {
		t.Fatalf("sw.js still contains unresolved placeholders")
	}

	// 2. 验证 repos.json 绝对不泄露本机物理路径
	reposBytes, err := os.ReadFile(filepath.Join(outDir, "static-data", "repos.json"))
	if err != nil {
		t.Fatalf("read repos.json: %v", err)
	}
	if strings.Contains(string(reposBytes), tmpRoot) || strings.Contains(string(reposBytes), `"Path"`) {
		t.Fatalf("repos.json leaked local filesystem path: %s", string(reposBytes))
	}

	// 3. 验证 routeMap 包含 .md 与 clean URL，且无隐藏文件或软链泄露
	routeMapBytes, err := os.ReadFile(filepath.Join(outDir, "static-data", "routes", "book.json"))
	if err != nil {
		t.Fatalf("read routes/book.json: %v", err)
	}
	var routeMap map[string]string
	if err := json.Unmarshal(routeMapBytes, &routeMap); err != nil {
		t.Fatalf("unmarshal routeMap: %v", err)
	}
	if routeMap["/book/ch1/01-intro.md"] == "" || routeMap["/book/ch1/01-intro"] == "" {
		t.Fatalf("expected both .md and clean URL in routeMap, got: %#v", routeMap)
	}
	if routeMap["/book/ch1/01-intro.md"] != routeMap["/book/ch1/01-intro"] {
		t.Fatalf("clean URL and .md route should point to same doc JSON")
	}
	for k := range routeMap {
		if strings.Contains(k, "leak") || strings.Contains(k, ".hidden") || strings.Contains(k, ".agents") || strings.Contains(k, "SKILL.md") {
			t.Fatalf("routeMap leaked forbidden path: %s", k)
		}
	}
	treeBytes, err := os.ReadFile(filepath.Join(outDir, "static-data", "trees", "book.json"))
	if err != nil {
		t.Fatalf("read trees/book.json: %v", err)
	}
	if strings.Contains(string(treeBytes), ".agents") || strings.Contains(string(treeBytes), "SKILL.md") {
		t.Fatalf("trees/book.json leaked .agents skill files")
	}
	if _, err := os.Stat(filepath.Join(outDir, "raw", "book", ".agents", "skills", "internal", "asset.png")); err == nil {
		t.Fatalf("raw export leaked .agents asset.png")
	}

	// 4. 验证搜索索引包含正文关键字
	searchBytes, err := os.ReadFile(filepath.Join(outDir, "static-data", "search", "book.json"))
	if err != nil {
		t.Fatalf("read search/book.json: %v", err)
	}
	if !strings.Contains(string(searchBytes), "CloudflarePagesZeroBackend") {
		t.Fatalf("search index missing document body content")
	}
	if strings.Contains(string(searchBytes), "TOP SECRET") {
		t.Fatalf("search index leaked symlinked outside secret")
	}

	// 5. 验证章级 OG HTML 壳、raw 附件、_headers、_redirects 与 sitemap.xml
	ogBytes, err := os.ReadFile(filepath.Join(outDir, "book", "ch1", "01-intro.html"))
	if err != nil {
		t.Fatalf("read chapter OG html: %v", err)
	}
	ogStr := string(ogBytes)
	if !strings.Contains(ogStr, "第一章 零后端架构") || !strings.Contains(ogStr, "测试静态书导出与中文 OG 摘要提取") {
		t.Fatalf("chapter OG html missing title/summary metadata")
	}

	if _, err := os.Stat(filepath.Join(outDir, "raw", "book", "assets", "pic.png")); err != nil {
		t.Fatalf("expected raw/book/assets/pic.png to exist: %v", err)
	}

	headersBytes, err := os.ReadFile(filepath.Join(outDir, "_headers"))
	if err != nil {
		t.Fatalf("read _headers: %v", err)
	}
	headersStr := string(headersBytes)
	for _, want := range []string{
		"/raw/*",
		"/raw/book/assets/widget.html",
		"! Content-Security-Policy",
		"sandbox allow-scripts allow-forms",
		"\n/book\n",
		"\n/book/*\n",
		"X-Content-Type-Options: nosniff",
	} {
		if !strings.Contains(headersStr, want) {
			t.Fatalf("_headers missing required security directive %q\n%s", want, headersStr)
		}
	}
	for _, bad := range []string{"/raw/*.html", "/raw/*.htm", "/raw/*.svg", "/raw/*.pdf", "/*.html"} {
		if strings.Contains(headersStr, bad) {
			t.Fatalf("_headers must not contain unsupported suffix wildcard %q\n%s", bad, headersStr)
		}
	}

	redirectsBytes, err := os.ReadFile(filepath.Join(outDir, "_redirects"))
	if err != nil {
		t.Fatalf("read _redirects: %v", err)
	}
	if strings.TrimSpace(string(redirectsBytes)) != "/* /index.html 200" {
		t.Fatalf("unexpected _redirects content: %q", string(redirectsBytes))
	}

	sitemapBytes, err := os.ReadFile(filepath.Join(outDir, "sitemap.xml"))
	if err != nil {
		t.Fatalf("read sitemap.xml: %v", err)
	}
	if !strings.Contains(string(sitemapBytes), "https://book.example.com/book/ch1/01-intro") {
		t.Fatalf("sitemap.xml missing chapter URL: %s", string(sitemapBytes))
	}
}

func TestValidateSafeOutDir(t *testing.T) {
	for _, bad := range []string{"", ".", "/", "   "} {
		if _, err := validateSafeOutDir(bad); err == nil {
			t.Fatalf("expected unsafe outDir %q to fail", bad)
		}
	}
	okPath, err := validateSafeOutDir("dist-pages")
	if err != nil || !strings.HasSuffix(okPath, "dist-pages") {
		t.Fatalf("expected dist-pages to pass, got %q, err=%v", okPath, err)
	}
}

func TestBuildStaticPagesMultiLocaleBook(t *testing.T) {
	tmpRoot := t.TempDir()
	bookDir := filepath.Join(tmpRoot, "bilingual-book")
	if err := os.MkdirAll(filepath.Join(bookDir, "zh-CN"), 0755); err != nil {
		t.Fatalf("mkdir zh-CN: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(bookDir, "en-US"), 0755); err != nil {
		t.Fatalf("mkdir en-US: %v", err)
	}

	zhDoc := "---\ntitle: 中文展示书\nsubtitle: 中文副标题\n---\n\n# 序言\n\n中文正文内容。\n"
	enDoc := "---\ntitle: English Showcase\nsubtitle: English subtitle\n---\n\n# Overview\n\nEnglish body content.\n"
	if err := os.WriteFile(filepath.Join(bookDir, "zh-CN", "00-overview.md"), []byte(zhDoc), 0644); err != nil {
		t.Fatalf("write zh doc: %v", err)
	}
	if err := os.WriteFile(filepath.Join(bookDir, "en-US", "00-overview.md"), []byte(enDoc), 0644); err != nil {
		t.Fatalf("write en doc: %v", err)
	}

	outDir := filepath.Join(tmpRoot, "dist-pages")
	report, err := BuildStaticPages(BuildPagesOptions{
		Dir:     bookDir,
		OutDir:  outDir,
		SiteURL: "https://doclens.zongqir.com",
	})
	if err != nil {
		t.Fatalf("BuildStaticPages multi-locale failed: %v", err)
	}
	if !report.SingleBook || len(report.Locales) != 2 {
		t.Fatalf("expected single-book multi-locale (2 locales), got single=%v locales=%v", report.SingleBook, report.Locales)
	}

	manifestBytes, err := os.ReadFile(filepath.Join(outDir, "static-data", "manifest.json"))
	if err != nil {
		t.Fatalf("read manifest: %v", err)
	}
	var m staticManifest
	if err := json.Unmarshal(manifestBytes, &m); err != nil {
		t.Fatalf("unmarshal manifest: %v", err)
	}
	if m.Locales["zh-CN"].Title != "中文展示书" || m.Locales["en-US"].Title != "English Showcase" {
		t.Fatalf("unexpected locale metadata: %#v", m.Locales)
	}
	if m.Locales["zh-CN"].RoutePrefix != "/zh" || m.Locales["en-US"].RoutePrefix != "/en" {
		t.Fatalf("unexpected locale prefixes: %#v", m.Locales)
	}

	enOG, err := os.ReadFile(filepath.Join(outDir, "en", "00-overview.html"))
	if err != nil {
		t.Fatalf("read en OG page: %v", err)
	}
	if !strings.Contains(string(enOG), "English Showcase") || strings.Contains(string(enOG), "中文展示书") {
		t.Fatalf("English OG page should use English branding without leaking Chinese title")
	}

	headersBytes, err := os.ReadFile(filepath.Join(outDir, "_headers"))
	if err != nil {
		t.Fatalf("read _headers: %v", err)
	}
	hStr := string(headersBytes)
	if !strings.Contains(hStr, "/zh/*") || !strings.Contains(hStr, "/en/*") {
		t.Fatalf("_headers missing /zh/* or /en/* CSP rules")
	}
	if strings.Contains(hStr, "/static-data/*") {
		t.Fatalf("_headers should scope static-data cache rules to subpaths to avoid duplicate Cache-Control on version.json")
	}
}
