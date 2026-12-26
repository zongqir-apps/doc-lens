package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSecurity_GetClientIP(t *testing.T) {
	// 验证 CF-Connecting-IP 必须优先于伪造的 X-Forwarded-For 和 X-Real-IP
	req := httptest.NewRequest("GET", "/api/test", nil)
	req.Header.Set("X-Forwarded-For", "1.1.1.1, 2.2.2.2")
	req.Header.Set("X-Real-IP", "3.3.3.3")
	req.Header.Set("CF-Connecting-IP", "4.4.4.4")
	req.RemoteAddr = "127.0.0.1:12345"

	ip := GetClientIP(req)
	if ip != "4.4.4.4" {
		t.Fatalf("expected CF-Connecting-IP '4.4.4.4', got '%s'", ip)
	}

	// 当无 CF 头时，优先 X-Real-IP（来自可信本机反代）
	req2 := httptest.NewRequest("GET", "/api/test", nil)
	req2.RemoteAddr = "127.0.0.1:12345"
	req2.Header.Set("X-Forwarded-For", "1.1.1.1")
	req2.Header.Set("X-Real-IP", "3.3.3.3")
	if ip2 := GetClientIP(req2); ip2 != "3.3.3.3" {
		t.Fatalf("expected X-Real-IP '3.3.3.3', got '%s'", ip2)
	}

	// 公网直连来源绝不可伪造 CF-Connecting-IP / X-Real-IP / X-Forwarded-For 绕过限流
	reqSpoof := httptest.NewRequest("GET", "/api/test", nil)
	reqSpoof.RemoteAddr = "203.0.113.50:54321"
	reqSpoof.Header.Set("CF-Connecting-IP", "8.8.8.8")
	reqSpoof.Header.Set("X-Real-IP", "9.9.9.9")
	reqSpoof.Header.Set("X-Forwarded-For", "1.1.1.1")
	if ipSpoof := GetClientIP(reqSpoof); ipSpoof != "203.0.113.50" {
		t.Fatalf("expected untrusted direct client IP '203.0.113.50', got spoofed '%s'", ipSpoof)
	}

	// 当仅有 RemoteAddr 时，正常剥离端口
	req3 := httptest.NewRequest("GET", "/api/test", nil)
	req3.RemoteAddr = "192.168.1.100:54321"
	if ip3 := GetClientIP(req3); ip3 != "192.168.1.100" {
		t.Fatalf("expected RemoteAddr host '192.168.1.100', got '%s'", ip3)
	}
}

func TestSecurity_IsSecureRequest(t *testing.T) {
	// 普通 HTTP
	req1 := httptest.NewRequest("GET", "http://localhost:18086", nil)
	if isSecureRequest(req1) {
		t.Fatalf("expected plain HTTP to be non-secure")
	}

	// 经由可信反代或 Cloudflare Tunnel 转发的 HTTPS
	req2 := httptest.NewRequest("GET", "http://localhost:18086", nil)
	req2.RemoteAddr = "127.0.0.1:12345"
	req2.Header.Set("X-Forwarded-Proto", "https")
	if !isSecureRequest(req2) {
		t.Fatalf("expected trusted X-Forwarded-Proto: https to be detected as secure")
	}

	req3 := httptest.NewRequest("GET", "http://localhost:18086", nil)
	req3.RemoteAddr = "127.0.0.1:12345"
	req3.Header.Set("CF-Visitor", `{"scheme":"https"}`)
	if !isSecureRequest(req3) {
		t.Fatalf("expected trusted CF-Visitor https to be detected as secure")
	}

	// 公网直连来源不得伪造 X-Forwarded-Proto / Origin / Referer 操纵 Secure 属性
	reqUntrusted := httptest.NewRequest("GET", "http://example.com:18086", nil)
	reqUntrusted.RemoteAddr = "203.0.113.50:54321"
	reqUntrusted.Header.Set("X-Forwarded-Proto", "https")
	reqUntrusted.Header.Set("Origin", "https://evil.example")
	if isSecureRequest(reqUntrusted) {
		t.Fatalf("untrusted public client must not spoof isSecureRequest via headers")
	}
}

func TestSecurity_SafeResolve_And_ForbiddenPaths(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "doclens_sec_test_*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	// 创建合法文件与敏感目录
	_ = os.WriteFile(filepath.Join(tempDir, "doc.md"), []byte("# Hello"), 0644)
	_ = os.MkdirAll(filepath.Join(tempDir, "vault"), 0755)
	_ = os.WriteFile(filepath.Join(tempDir, "vault", "secret.key"), []byte("secret"), 0600)
	_ = os.MkdirAll(filepath.Join(tempDir, ".git"), 0755)
	_ = os.WriteFile(filepath.Join(tempDir, ".git", "config"), []byte("[core]"), 0600)
	_ = os.WriteFile(filepath.Join(tempDir, ".env"), []byte("API_KEY=123"), 0600)
	_ = os.MkdirAll(filepath.Join(tempDir, "custom_ignored"), 0755)
	_ = os.WriteFile(filepath.Join(tempDir, "custom_ignored", "note.md"), []byte("ignore me"), 0644)

	repo := &RepoConfig{
		ID:          "test_repo",
		Name:        "Test Repo",
		Path:        tempDir,
		RoutePrefix: "/test",
		IgnoreDirs:  []string{"custom_ignored"},
	}
	rm := NewRepoManager([]RepoConfig{*repo})

	// 1. 合法路径应成功解析
	abs, err := rm.SafeResolve(repo, "doc.md")
	if err != nil || abs != filepath.Join(tempDir, "doc.md") {
		t.Fatalf("expected valid resolution, got: %s, err: %v", abs, err)
	}

	// 2. 经典目录穿越攻击应被拦截
	if _, err := rm.SafeResolve(repo, "../../etc/passwd"); err == nil {
		t.Fatalf("expected path traversal to fail")
	}
	if _, err := rm.SafeResolve(repo, "/etc/passwd"); err == nil {
		t.Fatalf("expected absolute path to fail")
	}

	// 3. 空字节攻击应被拦截
	if _, err := rm.SafeResolve(repo, "doc.md\x00/etc/passwd"); err == nil {
		t.Fatalf("expected null byte attack to fail")
	}

	// 4. 隐藏文件 (.git, .env) 应被拦截
	if _, err := rm.SafeResolve(repo, ".git/config"); err == nil {
		t.Fatalf("expected .git to be forbidden")
	}
	if _, err := rm.SafeResolve(repo, ".env"); err == nil {
		t.Fatalf("expected .env to be forbidden")
	}

	// 5. 全局受保护目录 (vault) 应被拦截
	if _, err := rm.SafeResolve(repo, "vault/secret.key"); err == nil {
		t.Fatalf("expected vault to be forbidden")
	}

	// 6. 仓库自定义 IgnoreDirs 应被拦截
	if _, err := rm.SafeResolve(repo, "custom_ignored/note.md"); err == nil {
		t.Fatalf("expected custom_ignored to be forbidden")
	}

	// 7. ReadFile 对 .env 的扩展名白名单拦截
	if _, err := rm.ReadFile(repo, ".env"); err == nil {
		t.Fatalf("expected ReadFile of .env to fail")
	}
}

func TestSecurity_IncludeDirsScopedOptIn(t *testing.T) {
	tempDir := t.TempDir()
	mustWrite := func(rel, content string) {
		full := filepath.Join(tempDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite("vault/topic/report.md", "# Report")
	mustWrite("vault/.env", "SECRET=1")
	mustWrite("vault/topic/node_modules/pkg.js", "module.exports = {}")
	mustWrite("other/vault/secret.md", "# Secret")
	mustWrite("vault/private/secret.md", "# Private")

	repo := &RepoConfig{
		ID:          "research",
		Name:        "Research",
		Path:        tempDir,
		RoutePrefix: "/research",
		IncludeDirs: []string{"vault"},
		IgnoreDirs:  []string{"vault/private"},
	}
	rm := NewRepoManager([]RepoConfig{*repo})
	defer rm.Close()

	// 1. 显式白名单内的 vault/topic/report.md 允许解析与入树
	if _, err := rm.SafeResolve(repo, "vault/topic/report.md"); err != nil {
		t.Fatalf("expected included vault/topic/report.md to resolve, got err: %v", err)
	}
	tree, err := rm.GetTree(repo.ID, true)
	if err != nil {
		t.Fatalf("GetTree failed: %v", err)
	}
	var paths []string
	var collect func(n *TreeNode)
	collect = func(n *TreeNode) {
		if n == nil {
			return
		}
		if !n.IsDir {
			paths = append(paths, n.Path)
		}
		for _, c := range n.Children {
			collect(c)
		}
	}
	collect(tree)
	if len(paths) != 1 || paths[0] != "vault/topic/report.md" {
		t.Fatalf("expected only [vault/topic/report.md] in tree, got: %v", paths)
	}

	// 2. 隐藏文件、嵌套全局受限目录、未列出同级 vault 与 ignore_dirs 覆盖路径必须全部拦截
	for _, blocked := range []string{
		"vault/.env",
		"vault/topic/node_modules/pkg.js",
		"other/vault/secret.md",
		"vault/private/secret.md",
	} {
		if _, err := rm.SafeResolve(repo, blocked); err == nil {
			t.Fatalf("expected %s to remain forbidden", blocked)
		}
	}
}

func TestSecurity_AllowAgentHiddenDirsOnly(t *testing.T) {
	tempDir := t.TempDir()
	outsideDir := t.TempDir()
	mustWrite := func(base, rel, content string) string {
		full := filepath.Join(base, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
		return full
	}

	mustWrite(tempDir, "01-guide/intro.md", "# Guide")
	mustWrite(tempDir, ".agents/skills/demo/SKILL.md", "# Demo Skill")
	mustWrite(tempDir, ".agent/skills/legacy/SKILL.md", "# Legacy Skill")
	mustWrite(tempDir, "sub/.agents/skills/x/references/note.md", "# Ref Note")
	mustWrite(tempDir, "foo/.agents", "not a dir")
	mustWrite(tempDir, ".agents/.env", "SECRET=1")
	mustWrite(tempDir, ".agents/.git/config", "[core]")
	mustWrite(tempDir, ".agents/skills/demo/.secret.md", "# Hidden")
	mustWrite(tempDir, ".claude/settings.json", "{}")
	mustWrite(tempDir, ".hidden/note.md", "# Hidden")
	mustWrite(tempDir, ".git/config", "[core]")
	mustWrite(tempDir, ".env", "API_KEY=1")

	linkedTargetDir := filepath.Join(outsideDir, "linked-skill")
	mustWrite(linkedTargetDir, "SKILL.md", "# Outside Skill")
	linkedTargetFile := mustWrite(outsideDir, "outside.md", "# Outside File")
	if err := os.Symlink(linkedTargetDir, filepath.Join(tempDir, ".agents", "skills", "linked")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(linkedTargetFile, filepath.Join(tempDir, ".agents", "skills", "demo", "link.md")); err != nil {
		t.Fatal(err)
	}

	repo := &RepoConfig{
		ID:          "agent_repo",
		Name:        "Agent Repo",
		Path:        tempDir,
		RoutePrefix: "/agent",
	}
	rm := NewRepoManager([]RepoConfig{*repo})
	defer rm.Close()

	// 1. 允许解析 .agents/.agent 下非隐藏真实文件
	for _, allowed := range []string{
		".agents/skills/demo/SKILL.md",
		".agent/skills/legacy/SKILL.md",
		"sub/.agents/skills/x/references/note.md",
	} {
		if _, err := rm.SafeResolve(repo, allowed); err != nil {
			t.Fatalf("expected %s to be allowed, got err: %v", allowed, err)
		}
	}

	// 2. 目录树应包含放行的 SKILL，排除所有隐藏项、同名普通文件与软链，且 .agents/.agent 排在普通目录之后
	tree, err := rm.GetTree(repo.ID, true)
	if err != nil {
		t.Fatalf("GetTree failed: %v", err)
	}
	var rootDirOrder []string
	for _, c := range tree.Children {
		if c.IsDir {
			rootDirOrder = append(rootDirOrder, c.Name)
		}
	}
	if len(rootDirOrder) != 4 || rootDirOrder[0] != "01-guide" || rootDirOrder[1] != "sub" || rootDirOrder[2] != ".agent" || rootDirOrder[3] != ".agents" {
		t.Fatalf("expected root dirs [01-guide sub .agent .agents], got %v", rootDirOrder)
	}

	seen := map[string]bool{}
	var collect func(n *TreeNode)
	collect = func(n *TreeNode) {
		if n == nil {
			return
		}
		if !n.IsDir {
			seen[n.Path] = true
		}
		for _, c := range n.Children {
			collect(c)
		}
	}
	collect(tree)
	for _, want := range []string{
		"01-guide/intro.md",
		".agents/skills/demo/SKILL.md",
		".agent/skills/legacy/SKILL.md",
		"sub/.agents/skills/x/references/note.md",
	} {
		if !seen[want] {
			t.Fatalf("expected %s in tree, got %v", want, seen)
		}
	}
	if len(seen) != 4 {
		t.Fatalf("expected exactly 4 files in tree, got %v", seen)
	}

	// 3. 拦截同名普通文件、嵌套隐藏文件、其他隐藏目录与符号链接
	for _, blocked := range []string{
		"foo/.agents",
		".agents/.env",
		".agents/.git/config",
		".agents/skills/demo/.secret.md",
		".claude/settings.json",
		".hidden/note.md",
		".git/config",
		".env",
		".agents/skills/linked/SKILL.md",
		".agents/skills/demo/link.md",
	} {
		if _, err := rm.SafeResolve(repo, blocked); err == nil {
			t.Fatalf("expected %s to remain forbidden", blocked)
		}
	}
}

func TestSecurity_RateLimiters(t *testing.T) {
	limiter := NewGlobalAPILimiter()

	// 突发限制为 3，速率为每秒 1 个
	// 前 3 次请求必须通过
	for i := 0; i < 3; i++ {
		if !limiter.Allow("ip1", 1.0, 3.0) {
			t.Fatalf("request %d should have been allowed", i+1)
		}
	}

	// 第 4 次应被拦截 (429)
	if limiter.Allow("ip1", 1.0, 3.0) {
		t.Fatalf("request 4 should have been blocked")
	}

	// 其他 IP 应不受影响
	if !limiter.Allow("ip2", 1.0, 3.0) {
		t.Fatalf("ip2 should have been allowed independently")
	}
}

func TestSecurity_HttpMaxBytesReader(t *testing.T) {
	tempDir, err := os.MkdirTemp("", "doclens_http_test_*")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(tempDir)

	repo := &RepoConfig{
		ID:          "test_repo",
		Name:        "Test Repo",
		Path:        tempDir,
		RoutePrefix: "/test",
	}
	rm := NewRepoManager([]RepoConfig{*repo})
	sm := NewShareManager(tempDir)
	defer sm.Close()
	cfg := &Config{
		StateDir: tempDir,
		Auth: AuthConfig{
			PasswordHash:  "$2a$10$abcdefghijklmnopqrstuvwxyz0123456789012345678901234567",
			SessionSecret: "test_secret_32_bytes_long_12345678",
			SessionDays:   1,
		},
	}
	app := &App{
		cfg: cfg,
		rm:  rm,
		sm:  sm,
	}

	handler := app.routes()

	// 1. 发送 5KB 庞大 Body 给 /api/auth/login（限制 1KB），预期报错并被拦截
	hugeLoginJSON := `{"password":"` + strings.Repeat("x", 5000) + `"}`
	reqLogin := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(hugeLoginJSON))
	reqLogin.Header.Set("Content-Type", "application/json")
	wLogin := httptest.NewRecorder()
	handler.ServeHTTP(wLogin, reqLogin)

	if wLogin.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized login body, got %d", wLogin.Code)
	}

	// 2. 发送 64KB 庞大 Body 给 /api/shares（限制 16KB），预期报错并被拦截
	hugeShareJSON := `{"repo_id":"test_repo","rel_path":"` + strings.Repeat("x", 64*1024) + `"}`
	reqShare := httptest.NewRequest("POST", "/api/shares", strings.NewReader(hugeShareJSON))
	reqShare.Header.Set("Content-Type", "application/json")
	token, _ := CreateSessionToken(app.sessionSigningKey(), 1)
	reqShare.AddCookie(&http.Cookie{Name: "doc_lens_session", Value: token})
	wShare := httptest.NewRecorder()
	handler.ServeHTTP(wShare, reqShare)

	if wShare.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for oversized share body, got %d", wShare.Code)
	}
}
