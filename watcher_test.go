package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func waitUntil(t *testing.T, timeout time.Duration, desc string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", desc)
}

func treeContainsPath(node *TreeNode, targetRel string) bool {
	if node == nil {
		return false
	}
	if !node.IsDir && node.Path == targetRel {
		return true
	}
	for _, c := range node.Children {
		if treeContainsPath(c, targetRel) {
			return true
		}
	}
	return false
}

func TestWatcher_AutoSyncNewDocAndSubdirIntoTreeAndSearch(t *testing.T) {
	repoDir := t.TempDir()
	_ = os.MkdirAll(filepath.Join(repoDir, "ignored_dir"), 0755)
	_ = os.WriteFile(filepath.Join(repoDir, "init.md"), []byte("# Init\n"), 0644)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	rm := NewRepoManagerWithContext(ctx, []RepoConfig{{
		ID:          "docs",
		Name:        "Docs",
		Path:        repoDir,
		RoutePrefix: "/docs",
		IgnoreDirs:  []string{"ignored_dir"},
	}})
	defer rm.Close()

	var eventCount atomic.Int32
	rm.StartWatcher(WatchConfig{
		MaxDirs:    64,
		DebounceMS: 100,
		SWRSeconds: 60,
	}, func(repoID, reason string) {
		eventCount.Add(1)
	})

	if !rm.IsRepoWatched("docs") {
		t.Fatalf("expected docs repo to be in fsnotify mode")
	}

	// 1. 预热初始树
	tree, err := rm.GetTree("docs", true)
	if err != nil || !treeContainsPath(tree, "init.md") {
		t.Fatalf("initial tree missing init.md: err=%v", err)
	}

	// 2. 写噪音文件（非白名单、隐藏文件、忽略目录）不应触发刷新事件
	baseEvents := eventCount.Load()
	_ = os.WriteFile(filepath.Join(repoDir, "temp.swp"), []byte("swap"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, ".hidden.md"), []byte("# Secret"), 0644)
	_ = os.WriteFile(filepath.Join(repoDir, "ignored_dir", "skip.md"), []byte("# Skip"), 0644)
	time.Sleep(180 * time.Millisecond)
	if got := eventCount.Load(); got != baseEvents {
		t.Fatalf("noise/hidden/ignored files should not trigger watcher events, before=%d after=%d", baseEvents, got)
	}

	// 3. 新建 Markdown 文档应自动进入目录树与标题/正文搜索（无需 forceRefresh）
	freshPath := filepath.Join(repoDir, "fresh-doc.md")
	_ = os.WriteFile(freshPath, []byte("# Fresh Doc\nContains FSNOTIFY_MARKER token.\n"), 0644)

	waitUntil(t, 2*time.Second, "fresh-doc.md in cached tree", func() bool {
		tr, err := rm.GetTree("docs", false)
		return err == nil && treeContainsPath(tr, "fresh-doc.md")
	})

	titleRes, err := rm.Search("docs", "fresh-doc", "title", 10)
	if err != nil || len(titleRes) == 0 {
		t.Fatalf("expected title search to find fresh-doc.md, got %+v err=%v", titleRes, err)
	}
	contentRes, err := rm.Search("docs", "FSNOTIFY_MARKER", "content", 10)
	if err != nil || len(contentRes) == 0 {
		t.Fatalf("expected content search to find FSNOTIFY_MARKER, got %+v err=%v", contentRes, err)
	}

	// 4. 动态创建嵌套子目录并写入新文件，应被动态纳管并自动同步
	nestedDir := filepath.Join(repoDir, "chapter1", "sub")
	_ = os.MkdirAll(nestedDir, 0755)
	time.Sleep(150 * time.Millisecond)
	_ = os.WriteFile(filepath.Join(nestedDir, "nested.md"), []byte("# Nested\n"), 0644)

	waitUntil(t, 2*time.Second, "chapter1/sub/nested.md in cached tree", func() bool {
		tr, err := rm.GetTree("docs", false)
		return err == nil && treeContainsPath(tr, "chapter1/sub/nested.md")
	})

	// 5. 删除文档应自动从缓存目录树移除
	_ = os.Remove(freshPath)
	waitUntil(t, 2*time.Second, "fresh-doc.md removed from cached tree", func() bool {
		tr, err := rm.GetTree("docs", false)
		return err == nil && !treeContainsPath(tr, "fresh-doc.md")
	})
}

func TestWatcher_BudgetDowngradePreservesSmallReposAndNestedLinkage(t *testing.T) {
	rootDir := t.TempDir()
	// 构造超大父仓（12 个子目录，超过 max_dirs=5 预算）+ 排在后面的嵌套小仓（仅 1 个目录）
	for i := 0; i < 10; i++ {
		_ = os.MkdirAll(filepath.Join(rootDir, fmt.Sprintf("bulk_%02d", i)), 0755)
	}
	childRepoDir := filepath.Join(rootDir, "career")
	_ = os.MkdirAll(childRepoDir, 0755)
	_ = os.WriteFile(filepath.Join(childRepoDir, "base.md"), []byte("# Base\n"), 0644)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	rm := NewRepoManagerWithContext(ctx, []RepoConfig{
		{ID: "all-code", Name: "All", Path: rootDir, RoutePrefix: "/files"},
		{ID: "career", Name: "Career", Path: childRepoDir, RoutePrefix: "/career"},
	})
	defer rm.Close()

	rm.StartWatcher(WatchConfig{
		MaxDirs:    5,
		DebounceMS: 100,
		SWRSeconds: 60,
	}, nil)

	activeWatches, modes := rm.WatcherStats()
	if modes["all-code"] != "swr" {
		t.Fatalf("expected oversized all-code repo to downgrade to swr, got %q", modes["all-code"])
	}
	if modes["career"] != "fsnotify" {
		t.Fatalf("expected small career repo to retain fsnotify budget, got %q", modes["career"])
	}
	if activeWatches != 1 {
		t.Fatalf("expected exact 1 active watch for career without leaking all-code watches, got %d", activeWatches)
	}

	// 预热两个仓库树
	_, _ = rm.GetTree("all-code", true)
	_, _ = rm.GetTree("career", true)

	// 在子仓新建文档：应联动同时刷新 career 和包含它的父仓 all-code
	_ = os.WriteFile(filepath.Join(childRepoDir, "linked.md"), []byte("# Linked\n"), 0644)

	waitUntil(t, 2*time.Second, "linked.md synced to career", func() bool {
		tr, err := rm.GetTree("career", false)
		return err == nil && treeContainsPath(tr, "linked.md")
	})
	waitUntil(t, 2*time.Second, "career/linked.md linked to parent all-code", func() bool {
		tr, err := rm.GetTree("all-code", false)
		return err == nil && treeContainsPath(tr, "career/linked.md")
	})
}

func TestWatcher_SWRBackgroundRefreshAndMetrics(t *testing.T) {
	app, repoDir, _, pass := newTestAppBundle(t)

	// 禁用 fsnotify，测试纯按需 SWR 自动刷新与防阻塞返回
	disabled := false
	app.rm.StartWatcher(WatchConfig{
		Enabled:    &disabled,
		SWRSeconds: 1,
	}, app.metrics.RecordWatchEvent)
	defer app.rm.Close()

	app.rm.cacheMu.Lock()
	app.rm.swrTTL = 30 * time.Millisecond
	app.rm.cacheMu.Unlock()

	_, err := app.rm.GetTree("docs", true)
	if err != nil {
		t.Fatalf("initial GetTree failed: %v", err)
	}

	// 写入新文档并等待超过 swrTTL
	_ = os.WriteFile(filepath.Join(repoDir, "swr-new.md"), []byte("# SWR Fresh\n"), 0644)
	time.Sleep(50 * time.Millisecond)

	// 第一次请求触发后台 SWR 刷新（且立刻不阻塞返回），随后缓存即包含新文档
	_, _ = app.rm.GetTree("docs", false)
	waitUntil(t, 2*time.Second, "swr-new.md visible after background SWR refresh", func() bool {
		tr, err := app.rm.GetTree("docs", false)
		return err == nil && treeContainsPath(tr, "swr-new.md")
	})

	// 校验 /readyz 与 /api/metrics 中的同步模式与指标输出
	h := app.routes()
	wReady := httptest.NewRecorder()
	h.ServeHTTP(wReady, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if wReady.Code != http.StatusOK {
		t.Fatalf("expected readyz 200, got %d", wReady.Code)
	}
	var readyBody map[string]any
	_ = json.Unmarshal(wReady.Body.Bytes(), &readyBody)
	modesMap, _ := readyBody["sync_modes"].(map[string]any)
	if modesMap["docs"] != "swr" {
		t.Fatalf("expected docs sync_mode=swr in /readyz, got %+v", readyBody)
	}

	// 记录一次 watch event 并验证 /api/metrics 导出
	app.metrics.RecordWatchEvent("docs", "create")
	cookie := loginAndGetCookie(t, h, pass)
	reqMetrics := httptest.NewRequest(http.MethodGet, "/api/metrics", nil)
	reqMetrics.RemoteAddr = "127.0.0.1:46001"
	reqMetrics.AddCookie(cookie)
	wMetrics := httptest.NewRecorder()
	h.ServeHTTP(wMetrics, reqMetrics)
	prom := wMetrics.Body.String()
	for _, expected := range []string{
		"doclens_watcher_watches_active 0",
		`doclens_repo_sync_mode{repo="docs",mode="swr"} 1`,
		`doclens_watcher_events_total{repo="docs",reason="create"} 1`,
	} {
		if !strings.Contains(prom, expected) {
			t.Fatalf("expected metric %q in /api/metrics output:\n%s", expected, prom)
		}
	}
}

func TestWatcher_UnreliableFSDetectionAndWatchModes(t *testing.T) {
	// 1. 校验 Linux 网络盘/虚拟盘魔数识别（NFS/SMB/CIFS/SMB2/9p/FUSE-VirtioFS/VBoxSF/VMHGFS/Ceph）与原生本地盘放行
	for _, tc := range []struct {
		magic      int64
		unreliable bool
	}{
		{0x6969, true},      // NFS
		{0x517b, true},      // SMB
		{0xff534d42, true},  // CIFS
		{0xfe534d42, true},  // SMB2
		{0x01021997, true},  // 9p
		{0x65735546, true},  // FUSE / VirtioFS
		{0x786f4256, true},  // VBoxSF
		{0xbacbacbc, true},  // VMHGFS
		{0x00c36400, true},  // Ceph
		{0xef53, false},     // ext4
		{0x9123683e, false}, // btrfs
		{0x58465342, false}, // xfs
	} {
		_, got := isUnreliableNotifyFSType(tc.magic)
		if got != tc.unreliable {
			t.Fatalf("isUnreliableNotifyFSType(0x%x) = %v, want %v", tc.magic, got, tc.unreliable)
		}
	}

	// 2. auto 模式下遇到不可靠文件系统（如 VirtioFS / NFS）必须自动降级为 swr，避免 30 分钟假死
	repoDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(repoDir, "a.md"), []byte("# A\n"), 0644)

	origDetect := detectUnreliableNotifyFSFn
	detectUnreliableNotifyFSFn = func(dir string) (string, bool) {
		return "fuse/virtiofs", true
	}
	defer func() { detectUnreliableNotifyFSFn = origDetect }()

	rmAuto := NewRepoManager([]RepoConfig{{ID: "net", Name: "Net", Path: repoDir, RoutePrefix: "/net"}})
	rmAuto.StartWatcher(WatchConfig{Mode: "auto"}, nil)
	defer rmAuto.Close()
	if rmAuto.IsRepoWatched("net") {
		t.Fatalf("expected auto watch mode to downgrade fuse/virtiofs repo to swr")
	}

	// 3. watch.mode=fsnotify 时允许强制启用 fsnotify
	rmForce := NewRepoManager([]RepoConfig{{ID: "net", Name: "Net", Path: repoDir, RoutePrefix: "/net"}})
	rmForce.StartWatcher(WatchConfig{Mode: "fsnotify"}, nil)
	defer rmForce.Close()
	if !rmForce.IsRepoWatched("net") {
		t.Fatalf("expected watch.mode=fsnotify to force fsnotify even on simulated FUSE")
	}

	// 4. watch.mode=swr 时全局关闭 fsnotify
	rmSWR := NewRepoManager([]RepoConfig{{ID: "net", Name: "Net", Path: repoDir, RoutePrefix: "/net"}})
	rmSWR.StartWatcher(WatchConfig{Mode: "swr"}, nil)
	defer rmSWR.Close()
	if rmSWR.IsRepoWatched("net") {
		t.Fatalf("expected watch.mode=swr to disable fsnotify")
	}
}

func TestWatcher_AllowsAgentSkillDirsOnly(t *testing.T) {
	repoDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(repoDir, "init.md"), []byte("# Init\n"), 0644)
	_ = os.MkdirAll(filepath.Join(repoDir, ".agents", "skills"), 0755)

	rm := NewRepoManager([]RepoConfig{{
		ID:          "docs",
		Name:        "Docs",
		Path:        repoDir,
		RoutePrefix: "/docs",
	}})
	defer rm.Close()

	var eventCount atomic.Int32
	rm.StartWatcher(WatchConfig{
		Mode:       "fsnotify",
		MaxDirs:    64,
		DebounceMS: 100,
		SWRSeconds: 60,
	}, func(repoID, reason string) {
		eventCount.Add(1)
	})

	if !rm.IsRepoWatched("docs") {
		t.Fatalf("expected docs repo to be watched")
	}
	if _, err := rm.GetTree("docs", true); err != nil {
		t.Fatalf("initial GetTree failed: %v", err)
	}

	// 1. .agents 下的隐藏文件不应触发刷新
	baseEvents := eventCount.Load()
	_ = os.WriteFile(filepath.Join(repoDir, ".agents", ".secret.md"), []byte("# Secret"), 0644)
	time.Sleep(180 * time.Millisecond)
	if got := eventCount.Load(); got != baseEvents {
		t.Fatalf("hidden file inside .agents should not trigger watcher events, before=%d after=%d", baseEvents, got)
	}

	// 2. .agents/skills/live/SKILL.md 应触发刷新并进入目录树
	liveDir := filepath.Join(repoDir, ".agents", "skills", "live")
	if err := os.MkdirAll(liveDir, 0755); err != nil {
		t.Fatal(err)
	}
	time.Sleep(80 * time.Millisecond)
	if err := os.WriteFile(filepath.Join(liveDir, "SKILL.md"), []byte("# Live Skill\n"), 0644); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, 2*time.Second, ".agents/skills/live/SKILL.md in cached tree", func() bool {
		tr, err := rm.GetTree("docs", false)
		return err == nil && treeContainsPath(tr, ".agents/skills/live/SKILL.md")
	})
}

func TestWatcher_AsyncStartupAndUtilityRepoSkipsWatch(t *testing.T) {
	kbDir := t.TempDir()
	utilDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(kbDir, "a.md"), []byte("# A\n"), 0644)
	_ = os.WriteFile(filepath.Join(utilDir, "b.md"), []byte("# B\n"), 0644)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	rm := NewRepoManagerWithContext(ctx, []RepoConfig{
		{ID: "kb", Name: "KB", Path: kbDir, RoutePrefix: "/kb"},
		{ID: "all-code", Name: "Code Root", Path: utilDir, RoutePrefix: "/files", Role: "utility"},
	})
	defer rm.Close()

	rm.StartWatcherAsync(WatchConfig{
		Mode:       "auto",
		MaxDirs:    64,
		DebounceMS: 80,
		SWRSeconds: 60,
	}, nil)

	waitUntil(t, 2*time.Second, "kb repo reaches fsnotify asynchronously", func() bool {
		return rm.IsRepoWatched("kb")
	})

	active, modes := rm.WatcherStats()
	if modes["all-code"] != "swr" {
		t.Fatalf("expected utility repo to skip fsnotify and remain swr, got %q", modes["all-code"])
	}
	if active != 1 {
		t.Fatalf("expected only kb dir watched (1), got %d", active)
	}
}
