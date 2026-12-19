package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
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
