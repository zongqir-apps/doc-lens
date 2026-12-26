package main

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

const (
	defaultWatchMaxDirs    = 2048
	defaultWatchDebounceMS = 1500
	defaultTreeSWRSeconds  = 60
	defaultWatchedTreeTTL  = 30 * time.Minute
	maxTreeScanDepth       = 10
)

type repoWatchMeta struct {
	id         string
	realRoot   string
	ignoreMap  map[string]bool
	includeMap map[string]bool
	mode       string // "fsnotify" | "swr"
}

// RepoWatcher 带全局 Watch 硬预算、物理路径去重、防抖合并与自动 SWR 降级的目录监听引擎
type RepoWatcher struct {
	rm        *RepoManager
	watcher   *fsnotify.Watcher
	maxDirs   int
	debounce  time.Duration
	watchMode string // auto | fsnotify | swr

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	mu          sync.Mutex
	closed      bool
	watchedDirs map[string]int // realDir -> refcount across watched repos
	repos       map[string]*repoWatchMeta
	timers      map[string]*time.Timer
	onEvent     func(repoID, reason string)
}

var detectUnreliableNotifyFSFn = detectUnreliableNotifyFS

func NewRepoWatcher(parent context.Context, rm *RepoManager, cfg WatchConfig, onEvent func(repoID, reason string)) *RepoWatcher {
	if parent == nil {
		parent = context.Background()
	}
	maxDirs := cfg.MaxDirs
	if maxDirs <= 0 {
		maxDirs = defaultWatchMaxDirs
	}
	debounceMS := cfg.DebounceMS
	if debounceMS <= 0 {
		debounceMS = defaultWatchDebounceMS
	}

	ctx, cancel := context.WithCancel(parent)
	watchMode := cfg.EffectiveMode()
	rw := &RepoWatcher{
		rm:          rm,
		maxDirs:     maxDirs,
		debounce:    time.Duration(debounceMS) * time.Millisecond,
		watchMode:   watchMode,
		ctx:         ctx,
		cancel:      cancel,
		watchedDirs: make(map[string]int),
		repos:       make(map[string]*repoWatchMeta),
		timers:      make(map[string]*time.Timer),
		onEvent:     onEvent,
	}

	for _, r := range rm.repos {
		realRoot := resolveCanonicalDir(r.Path)
		rw.repos[r.ID] = &repoWatchMeta{
			id:         r.ID,
			realRoot:   realRoot,
			ignoreMap:  buildIgnoreMap(r.IgnoreDirs),
			includeMap: buildIncludeMap(r.IncludeDirs),
			mode:       "swr",
		}
	}

	if !cfg.IsEnabled() || watchMode == "swr" {
		slog.Info("repo watcher disabled by config; all repositories use on-demand SWR", "watch_mode", watchMode)
		return rw
	}

	fsw, err := fsnotify.NewWatcher()
	if err != nil {
		slog.Warn("failed to initialize fsnotify watcher; falling back to SWR", "error", err)
		return rw
	}
	rw.watcher = fsw

	rw.registerAllRepos()

	rw.wg.Add(1)
	go rw.eventLoop()
	return rw
}

func resolveCanonicalDir(p string) string {
	abs, err := filepath.Abs(p)
	if err != nil {
		abs = filepath.Clean(p)
	}
	if realPath, err := filepath.EvalSymlinks(abs); err == nil {
		return filepath.Clean(realPath)
	}
	return filepath.Clean(abs)
}

func buildIgnoreMap(ignores []string) map[string]bool {
	m := make(map[string]bool, len(ignores))
	for _, ign := range ignores {
		clean := strings.Trim(filepath.ToSlash(filepath.Clean(filepath.FromSlash(ign))), "/")
		if clean != "" && clean != "." {
			m[clean] = true
		}
	}
	return m
}

func isPathIgnoredForRepo(relSlash string, ignoreMap, includeMap map[string]bool) bool {
	if relSlash == "" || relSlash == "." {
		return false
	}
	parts := strings.Split(relSlash, "/")
	cur := ""
	for _, part := range parts {
		if part == "" || part == "." {
			continue
		}
		if cur == "" {
			cur = part
		} else {
			cur += "/" + part
		}
		if isGloballyIgnoredDir(part, cur, includeMap) {
			return true
		}
	}
	for ign := range ignoreMap {
		if relSlash == ign || strings.HasPrefix(relSlash, ign+"/") {
			return true
		}
	}
	return false
}

// collectWatchableDirs 预扫描某个仓库需要监听的物理目录，一旦所需新增 watch 数超过预算即提前中止
func (rw *RepoWatcher) collectWatchableDirsLocked(realRoot string, ignoreMap, includeMap map[string]bool, remainingBudget int) ([]string, bool) {
	info, err := os.Stat(realRoot)
	if err != nil || !info.IsDir() {
		return nil, false
	}

	var dirs []string
	newNeeded := 0
	overBudget := false

	var walk func(rel string, depth int)
	walk = func(rel string, depth int) {
		if overBudget || depth > maxTreeScanDepth {
			return
		}
		abs := realRoot
		if rel != "" {
			abs = filepath.Join(realRoot, rel)
		}
		if _, already := rw.watchedDirs[abs]; !already {
			newNeeded++
			if newNeeded > remainingBudget {
				overBudget = true
				return
			}
		}
		dirs = append(dirs, abs)

		if depth == maxTreeScanDepth {
			return
		}
		entries, err := os.ReadDir(abs)
		if err != nil {
			return
		}
		for _, entry := range entries {
			if overBudget {
				return
			}
			if !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			name := entry.Name()
			if strings.HasPrefix(name, ".") && !isAllowedHiddenDirName(name) {
				continue
			}
			childRel := name
			if rel != "" {
				childRel = rel + "/" + name
			}
			if isGloballyIgnoredDir(name, childRel, includeMap) || ignoreMap[childRel] {
				continue
			}
			walk(childRel, depth+1)
		}
	}

	walk("", 0)
	if overBudget {
		return nil, true
	}
	return dirs, false
}

func (rw *RepoWatcher) registerAllRepos() {
	rw.mu.Lock()
	defer rw.mu.Unlock()
	if rw.watcher == nil {
		return
	}

	for _, r := range rw.rm.repos {
		meta := rw.repos[r.ID]
		if meta == nil {
			continue
		}
		// auto 模式下自动识别网络盘/跨宿主机虚拟文件系统（NFS/SMB/CIFS/9p/FUSE/VirtioFS），
		// 主动降级按需 SWR（默认 60s），避免被误判为 fsnotify 后退化为 30 分钟假死延迟
		if rw.watchMode == "auto" && detectUnreliableNotifyFSFn != nil {
			if fsName, unreliable := detectUnreliableNotifyFSFn(meta.realRoot); unreliable {
				meta.mode = "swr"
				slog.Info("unreliable inotify filesystem detected; using on-demand SWR (set watch.mode=fsnotify to force)",
					"repo", r.ID, "fs", fsName, "path", meta.realRoot)
				continue
			}
		}
		remaining := rw.maxDirs - len(rw.watchedDirs)
		if remaining <= 0 {
			meta.mode = "swr"
			continue
		}

		dirs, overBudget := rw.collectWatchableDirsLocked(meta.realRoot, meta.ignoreMap, meta.includeMap, remaining)
		if overBudget {
			meta.mode = "swr"
			slog.Info("repo exceeds watch directory budget; using on-demand SWR",
				"repo", r.ID, "remaining_budget", remaining, "max_dirs", rw.maxDirs)
			continue
		}
		if len(dirs) == 0 {
			meta.mode = "swr"
			continue
		}

		var addedNew []string
		var incrementedExisting []string
		failed := false
		for _, d := range dirs {
			if rw.watchedDirs[d] > 0 {
				rw.watchedDirs[d]++
				incrementedExisting = append(incrementedExisting, d)
				continue
			}
			if err := rw.watcher.Add(d); err != nil {
				slog.Warn("fsnotify watch registration failed; downgrading repo to SWR",
					"repo", r.ID, "error", err)
				failed = true
				break
			}
			rw.watchedDirs[d] = 1
			addedNew = append(addedNew, d)
		}

		if failed {
			// 仅回滚本仓真实新增与真实递增过的引用计数，避免误减其他仓 watch 计数
			for _, d := range addedNew {
				_ = rw.watcher.Remove(d)
				delete(rw.watchedDirs, d)
			}
			for _, d := range incrementedExisting {
				if rw.watchedDirs[d] > 1 {
					rw.watchedDirs[d]--
				}
			}
			meta.mode = "swr"
			continue
		}

		meta.mode = "fsnotify"
		slog.Info("repo watcher registered", "repo", r.ID, "dirs", len(dirs), "total_watches", len(rw.watchedDirs))
	}
}

func (rw *RepoWatcher) eventLoop() {
	defer rw.wg.Done()
	for {
		select {
		case <-rw.ctx.Done():
			return
		case event, ok := <-rw.watcher.Events:
			if !ok {
				return
			}
			rw.handleEvent(event)
		case err, ok := <-rw.watcher.Errors:
			if !ok {
				return
			}
			slog.Warn("fsnotify watcher error", "error", err)
		}
	}
}

func (rw *RepoWatcher) handleEvent(event fsnotify.Event) {
	// 仅改权限（Chmod）不会改变目录树或文件内容
	if event.Op == fsnotify.Chmod {
		return
	}
	eventPath := filepath.Clean(event.Name)
	if eventPath == "" || eventPath == "." {
		return
	}

	isCreate := event.Op&fsnotify.Create != 0
	isRemoveOrRename := event.Op&(fsnotify.Remove|fsnotify.Rename) != 0
	isWrite := event.Op&fsnotify.Write != 0

	// 检查是否是新建的普通子目录（跳过软链）
	isNewDir := false
	if isCreate {
		if info, err := os.Lstat(eventPath); err == nil && info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
			isNewDir = true
		}
	}

	type pendingEvent struct {
		repoID string
		reason string
	}
	var toNotify []pendingEvent

	rw.mu.Lock()
	if rw.closed {
		rw.mu.Unlock()
		return
	}

	// 删除/重命名时回收已追踪目录及其全部子目录 watch，防止目录树移动/删除后 watch 泄漏
	wasWatchedDir := false
	if isRemoveOrRename {
		prefix := eventPath + string(filepath.Separator)
		for watchedPath := range rw.watchedDirs {
			if watchedPath == eventPath || strings.HasPrefix(watchedPath, prefix) {
				wasWatchedDir = true
				if rw.watcher != nil {
					_ = rw.watcher.Remove(watchedPath)
				}
				delete(rw.watchedDirs, watchedPath)
			}
		}
	}

	baseName := filepath.Base(eventPath)
	ext := strings.ToLower(filepath.Ext(baseName))
	isDocFile := isAllowedDocFile(baseName, ext)

	// 既不是目录（新建或已监听删除），也不是允许的文档/源码文件，则直接忽略（过滤 .swp/.tmp/图片等噪音）
	if !isNewDir && !wasWatchedDir && !isDocFile {
		// 对未在 watchedDirs 里但被删除的空目录/重命名目录也放行（无扩展名且 Remove/Rename）
		if !(isRemoveOrRename && ext == "") {
			rw.mu.Unlock()
			return
		}
	}

	// 仅对 Create/Remove/Rename/Write 命中受影响仓库（支持嵌套父子仓库联动刷新）
	if !isCreate && !isRemoveOrRename && !isWrite {
		rw.mu.Unlock()
		return
	}

	reason := "change"
	switch {
	case isNewDir:
		reason = "dir_create"
	case isCreate:
		reason = "create"
	case isRemoveOrRename:
		reason = "remove"
	case isWrite:
		reason = "write"
	}

	for _, meta := range rw.repos {
		rel, ok := relativeWithinRoot(meta.realRoot, eventPath)
		if !ok {
			continue
		}
		if isPathIgnoredForRepo(rel, meta.ignoreMap, meta.includeMap) {
			continue
		}

		// 若该仓处于 fsnotify 模式且有新建子目录，动态递归纳管新目录树（若耗尽预算则自动降级 SWR）
		if isNewDir && meta.mode == "fsnotify" && rw.watcher != nil {
			if !rw.watchNewSubtreeLocked(meta, eventPath, rel) {
				meta.mode = "swr"
				slog.Info("dynamic watch budget exhausted; downgrading repo to on-demand SWR",
					"repo", meta.id, "max_dirs", rw.maxDirs)
			}
		}

		if rw.scheduleRefreshLocked(meta.id) {
			toNotify = append(toNotify, pendingEvent{repoID: meta.id, reason: reason})
		}
	}
	onEvent := rw.onEvent
	rw.mu.Unlock()

	if onEvent != nil {
		for _, ev := range toNotify {
			onEvent(ev.repoID, ev.reason)
		}
	}
}

func relativeWithinRoot(realRoot, absPath string) (string, bool) {
	if absPath == realRoot {
		return "", true
	}
	prefix := realRoot + string(filepath.Separator)
	if !strings.HasPrefix(absPath, prefix) {
		return "", false
	}
	rel := strings.TrimPrefix(absPath, prefix)
	return filepath.ToSlash(rel), true
}

func (rw *RepoWatcher) watchNewSubtreeLocked(meta *repoWatchMeta, absDir, relSlash string) bool {
	depth := strings.Count(relSlash, "/") + 1
	if depth > maxTreeScanDepth {
		return true
	}
	budgetOK := true
	var walk func(curAbs, curRel string, curDepth int)
	walk = func(curAbs, curRel string, curDepth int) {
		if !budgetOK || curDepth > maxTreeScanDepth {
			return
		}
		if rw.watchedDirs[curAbs] > 0 {
			rw.watchedDirs[curAbs]++
		} else {
			if len(rw.watchedDirs) >= rw.maxDirs {
				budgetOK = false
				return
			}
			if err := rw.watcher.Add(curAbs); err != nil {
				slog.Warn("failed to watch newly created subdirectory", "repo", meta.id, "error", err)
				budgetOK = false
				return
			}
			rw.watchedDirs[curAbs] = 1
		}
		entries, err := os.ReadDir(curAbs)
		if err != nil {
			return
		}
		for _, entry := range entries {
			if !budgetOK {
				return
			}
			if !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			name := entry.Name()
			childRel := name
			if curRel != "" {
				childRel = curRel + "/" + name
			}
			if isGloballyIgnoredDir(name, childRel, meta.includeMap) || isPathIgnoredForRepo(childRel, meta.ignoreMap, meta.includeMap) {
				continue
			}
			walk(filepath.Join(curAbs, name), childRel, curDepth+1)
		}
	}
	walk(absDir, relSlash, depth)
	return budgetOK
}

func (rw *RepoWatcher) scheduleRefreshLocked(repoID string) bool {
	if rw.closed {
		return false
	}
	if t, exists := rw.timers[repoID]; exists {
		t.Stop()
		delete(rw.timers, repoID)
	}
	var timer *time.Timer
	timer = time.AfterFunc(rw.debounce, func() {
		rw.mu.Lock()
		if rw.timers[repoID] == timer {
			delete(rw.timers, repoID)
		}
		if rw.closed || rw.ctx.Err() != nil {
			rw.mu.Unlock()
			return
		}
		rw.wg.Add(1)
		rw.mu.Unlock()

		defer rw.wg.Done()
		if _, err := rw.rm.RefreshTreeNow(repoID); err != nil {
			slog.Warn("watcher tree refresh failed", "repo", repoID, "error", err)
		}
	})
	rw.timers[repoID] = timer
	return true
}

func (rw *RepoWatcher) IsRepoWatched(repoID string) bool {
	if rw == nil {
		return false
	}
	rw.mu.Lock()
	defer rw.mu.Unlock()
	meta, ok := rw.repos[repoID]
	return ok && meta.mode == "fsnotify"
}

func (rw *RepoWatcher) Stats() (activeWatches int, modes map[string]string) {
	modes = make(map[string]string)
	if rw == nil {
		return 0, modes
	}
	rw.mu.Lock()
	defer rw.mu.Unlock()
	activeWatches = len(rw.watchedDirs)
	for id, meta := range rw.repos {
		modes[id] = meta.mode
	}
	return activeWatches, modes
}

func (rw *RepoWatcher) Close() {
	if rw == nil {
		return
	}
	rw.mu.Lock()
	if rw.closed {
		rw.mu.Unlock()
		return
	}
	rw.closed = true
	for id, t := range rw.timers {
		t.Stop()
		delete(rw.timers, id)
	}
	fsw := rw.watcher
	rw.mu.Unlock()

	rw.cancel()
	if fsw != nil {
		_ = fsw.Close()
	}
	rw.wg.Wait()
}
