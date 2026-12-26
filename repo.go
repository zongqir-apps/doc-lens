package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/hashicorp/golang-lru/v2/simplelru"
	"golang.org/x/sync/singleflight"
)

func isASCIIDigit(b byte) bool {
	return b >= '0' && b <= '9'
}

// naturalLess 实现自然排序比较：将字符串拆分为文本段和数字段交替序列，
// 文本段按 UTF-8 rune 大小写不敏感字典序比较，数字段按数值大小比较。
// 例如: "2-foo" < "10-foo"（数值 2 < 10），而非字典序 "10" < "2"。
func naturalLess(a, b string) bool {
	ia, ib := 0, 0
	for ia < len(a) && ib < len(b) {
		aDigit, bDigit := isASCIIDigit(a[ia]), isASCIIDigit(b[ib])

		switch {
		case aDigit && bDigit:
			// 跳过前导零
			nza, nzb := ia, ib
			for nza < len(a) && a[nza] == '0' {
				nza++
			}
			for nzb < len(b) && b[nzb] == '0' {
				nzb++
			}
			// 找到数字段结尾
			ea, eb := nza, nzb
			for ea < len(a) && isASCIIDigit(a[ea]) {
				ea++
			}
			for eb < len(b) && isASCIIDigit(b[eb]) {
				eb++
			}
			lenA, lenB := ea-nza, eb-nzb
			// 有效位数不同 → 位数少的更小
			if lenA != lenB {
				return lenA < lenB
			}
			// 有效位数相同 → 逐字符比较数字
			for k := 0; k < lenA; k++ {
				if a[nza+k] != b[nzb+k] {
					return a[nza+k] < b[nzb+k]
				}
			}
			// 数值完全相等 → 前导零多的排前面（稳定性）
			if (nza - ia) != (nzb - ib) {
				return (nza - ia) > (nzb - ib)
			}
			ia, ib = ea, eb

		case aDigit != bDigit:
			// 数字段 < 非数字段（数字开头的排前面）
			return aDigit

		default:
			// 两个都是非数字字符，按完整 UTF-8 rune 大小写不敏感比较
			ra, sa := utf8.DecodeRuneInString(a[ia:])
			rb, sb := utf8.DecodeRuneInString(b[ib:])
			la, lb := unicode.ToLower(ra), unicode.ToLower(rb)
			if la != lb {
				return la < lb
			}
			ia += sa
			ib += sb
		}
	}
	// 短串是长串的前缀 → 短串更小；完全相等时退回原始字节序确保大小写排序稳定
	if len(a) != len(b) {
		return len(a) < len(b)
	}
	return a < b
}

var ignoredDirNames = map[string]bool{
	".git":          true,
	"node_modules":  true,
	"__pycache__":   true,
	".venv":         true,
	"venv":          true,
	".DS_Store":     true,
	"dist":          true,
	"target":        true,
	"build":         true,
	".pytest_cache": true,
	".mypy_cache":   true,
	".idea":         true,
	".vscode":       true,
	"cache":         true,
	".cache":        true,
	".turbo":        true,
	"comics":        true,
	"downloads":     true,
	"tmp":           true,
	"temp":          true,
	"sources":       true,
	"artifacts":     true,
	".state":        true,
	"vendor":        true,
	"coverage":      true,
	"logs":          true,
	"log":           true,
	"vault":         true,
}

// allowedHiddenDirNames 仅精准放行 Agent 技能配置目录；其他 "." 开头目录与文件（.git/.env/.ssh/.claude 等）严格拦截。
var allowedHiddenDirNames = map[string]bool{
	".agents": true,
	".agent":  true,
}

func isAllowedHiddenDirName(name string) bool {
	return allowedHiddenDirNames[name]
}

// 文档与有效源码文件白名单（排除海量漫画压缩包、图片、编译二进制、字体地图等杂质）
var allowedDocExtensions = map[string]bool{
	".md":         true,
	".markdown":   true,
	".mdown":      true,
	".html":       true,
	".htm":        true,
	".py":         true,
	".sh":         true,
	".bash":       true,
	".zsh":        true,
	".json":       true,
	".yaml":       true,
	".yml":        true,
	".go":         true,
	".rs":         true,
	".js":         true,
	".ts":         true,
	".css":        true,
	".sql":        true,
	".toml":       true,
	".xml":        true,
	".c":          true,
	".cpp":        true,
	".h":          true,
	".conf":       true,
	".ini":        true,
	".txt":        true,
	".csv":        true,
	".java":       true,
	".kt":         true,
	".kts":        true,
	".scala":      true,
	".proto":      true,
	".dockerfile": true,
	".gradle":     true,
	".properties": true,
	".pdf":        true,
}

func isAllowedDocFile(name, ext string) bool {
	if allowedDocExtensions[ext] {
		return true
	}
	lower := strings.ToLower(name)
	return lower == "dockerfile" || lower == "makefile"
}

type TreeNode struct {
	Name              string      `json:"name"`
	Path              string      `json:"path"` // 相对于仓库根目录的相对路径 (URL friendly: 使用正斜杠 /)
	IsDir             bool        `json:"is_dir"`
	IsRepo            bool        `json:"is_repo,omitempty"`
	Size              int64       `json:"size,omitempty"`
	ModTime           int64       `json:"mod_time"`
	Ext               string      `json:"ext,omitempty"`
	HasChildren       bool        `json:"has_children,omitempty"`
	ChildrenTruncated bool        `json:"children_truncated,omitempty"`
	Children          []*TreeNode `json:"children,omitempty"`
}

// PruneTreeNode 从完整目录树定位 dirPath 并裁剪至指定最大深度 maxDepth（限制 1..8）。
// 若某目录存在子节点但因达到深度上限未展开，则置 HasChildren=true、ChildrenTruncated=true、Children=nil。
func PruneTreeNode(root *TreeNode, dirPath string, maxDepth int) (*TreeNode, bool) {
	if root == nil {
		return nil, false
	}
	if maxDepth <= 0 {
		maxDepth = 2
	} else if maxDepth > 8 {
		maxDepth = 8
	}

	target := root
	norm := strings.Trim(strings.ReplaceAll(strings.TrimSpace(dirPath), "\\", "/"), "/")
	if norm != "" && norm != "." {
		for _, seg := range strings.Split(norm, "/") {
			if seg == "" || seg == "." {
				continue
			}
			if seg == ".." {
				return nil, false
			}
			var next *TreeNode
			for _, ch := range target.Children {
				if ch != nil && ch.Name == seg && ch.IsDir {
					next = ch
					break
				}
			}
			if next == nil {
				return nil, false
			}
			target = next
		}
	}

	var clone func(node *TreeNode, depth int) *TreeNode
	clone = func(node *TreeNode, depth int) *TreeNode {
		cp := &TreeNode{
			Name:    node.Name,
			Path:    node.Path,
			IsDir:   node.IsDir,
			IsRepo:  node.IsRepo,
			Size:    node.Size,
			ModTime: node.ModTime,
			Ext:     node.Ext,
		}
		if node.IsDir && len(node.Children) > 0 {
			cp.HasChildren = true
			if depth >= maxDepth {
				cp.ChildrenTruncated = true
				return cp
			}
			cp.Children = make([]*TreeNode, 0, len(node.Children))
			for _, ch := range node.Children {
				if ch == nil {
					continue
				}
				cp.Children = append(cp.Children, clone(ch, depth+1))
			}
		}
		return cp
	}
	return clone(target, 0), true
}

type RepoSummary struct {
	RepoConfig
	DocCount      int   `json:"doc_count"`
	SkillCount    int   `json:"skill_count,omitempty"`
	LatestModTime int64 `json:"latest_mod_time"`
}

var metaDocFilenames = map[string]struct{}{
	"readme.md":       {},
	"agents.md":       {},
	"claude.md":       {},
	"skill.md":        {},
	"summary.md":      {},
	"index.md":        {},
	"changelog.md":    {},
	"license.md":      {},
	"contributing.md": {},
	"todo.md":         {},
}

func isMetaDocFilename(name string) bool {
	_, ok := metaDocFilenames[strings.ToLower(strings.TrimSpace(name))]
	return ok
}

func isSkillDocFilename(name string) bool {
	return strings.EqualFold(strings.TrimSpace(name), "skill.md")
}

// deriveSkillDisplayName 从 .agents/skills/<name>/SKILL.md 路径提取可读技能名称（避免所有 SKILL.md 撞名显示为 "SKILL"）
func deriveSkillDisplayName(relPath string) string {
	norm := strings.Trim(filepath.ToSlash(filepath.Clean(filepath.FromSlash(relPath))), "/")
	if norm == "" || norm == "." {
		return ""
	}
	segs := strings.Split(norm, "/")
	if len(segs) < 2 || !isSkillDocFilename(segs[len(segs)-1]) {
		return ""
	}
	dirSegs := segs[:len(segs)-1]
	idx := 0
	if idx < len(dirSegs) && isAllowedHiddenDirName(dirSegs[idx]) {
		idx++
	}
	if idx < len(dirSegs) && (strings.EqualFold(dirSegs[idx], "skills") || strings.EqualFold(dirSegs[idx], "skill")) {
		idx++
	}
	rem := dirSegs[idx:]
	if len(rem) == 0 {
		return ""
	}
	if len(rem) == 1 {
		return rem[0]
	}
	return strings.Join(rem, " / ")
}

func isAgentSkillDocExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".md", ".markdown", ".mdown", ".html", ".txt", ".pdf":
		return true
	default:
		return false
	}
}

func isMarkdownExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".md", ".markdown", ".mdown":
		return true
	default:
		return false
	}
}

// extractMarkdownHeadMeta 仅读取 Markdown 文件头部 4KB 提取 Frontmatter (name/title/tags) 与首个 H1，零重依赖
func extractMarkdownHeadMeta(absPath string) (fmName, fmTitle, h1 string, tags []string) {
	f, err := os.Open(absPath)
	if err != nil {
		return "", "", "", nil
	}
	defer f.Close()

	buf, err := io.ReadAll(io.LimitReader(f, 4096))
	if err != nil || len(buf) == 0 {
		return "", "", "", nil
	}
	text := string(buf)
	fm, _, body := parseMarkdownFrontmatter(text)
	if len(fm) > 0 {
		if s, ok := fm["name"].(string); ok {
			fmName = strings.TrimSpace(s)
		}
		if s, ok := fm["title"].(string); ok {
			fmTitle = strings.TrimSpace(s)
		}
		extractTags := func(v any) {
			switch tv := v.(type) {
			case string:
				for _, part := range strings.Split(tv, ",") {
					if p := strings.TrimSpace(part); p != "" {
						tags = append(tags, p)
					}
				}
			case []any:
				for _, item := range tv {
					if p := strings.TrimSpace(fmt.Sprint(item)); p != "" {
						tags = append(tags, p)
					}
				}
			}
		}
		if v, ok := fm["tags"]; ok {
			extractTags(v)
		} else if v, ok := fm["tag"]; ok {
			extractTags(v)
		}
	}

	inFence := false
	for _, line := range strings.Split(body, "\n") {
		trimmed := strings.TrimSpace(strings.TrimRight(line, "\r"))
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		if strings.HasPrefix(trimmed, "# ") {
			h1 = strings.TrimSpace(strings.TrimPrefix(trimmed, "# "))
			break
		}
	}
	return fmName, fmTitle, h1, tags
}

func isAgentMetaDirPath(relPath string) bool {
	norm := strings.Trim(filepath.ToSlash(filepath.Clean(filepath.FromSlash(relPath))), "/")
	if norm == "" || norm == "." {
		return false
	}
	for _, part := range strings.Split(norm, "/") {
		if isAllowedHiddenDirName(part) {
			return true
		}
	}
	return false
}

func isMetaDocPath(relPath string) bool {
	if isAgentMetaDirPath(relPath) {
		return true
	}
	norm := filepath.ToSlash(relPath)
	return isMetaDocFilename(path.Base(norm))
}

func isUtilityRepoRole(role string) bool {
	return strings.EqualFold(strings.TrimSpace(role), "utility")
}

func isSummaryDocExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".md", ".markdown", ".mdown", ".pdf", ".html":
		return true
	default:
		return false
	}
}

// GetRepoSummaries returns repository metadata enriched with precomputed O(1) document/skill counts and latest activity.
// Utility repositories (e.g. physical root supersets) are skipped to avoid scanning multi-MB trees on hot paths.
func (rm *RepoManager) GetRepoSummaries() []RepoSummary {
	out := make([]RepoSummary, 0, len(rm.repos))
	for _, repo := range rm.repos {
		summary := RepoSummary{RepoConfig: repo}
		if isUtilityRepoRole(repo.Role) {
			out = append(out, summary)
			continue
		}
		cached, err := rm.GetCachedTree(repo.ID, false)
		if err != nil || cached == nil || cached.Root == nil {
			out = append(out, summary)
			continue
		}
		summary.DocCount = cached.Stats.DocCount
		summary.SkillCount = cached.Stats.SkillCount
		summary.LatestModTime = cached.Stats.LatestModTime
		out = append(out, summary)
	}
	return out
}

type RecentFileInfo struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	FullRoute string `json:"full_route"`
	ModTime   int64  `json:"mod_time"`
	Size      int64  `json:"size"`
	RepoID    string `json:"repo_id"`
	RepoName  string `json:"repo_name"`
}

type FileContentResponse struct {
	Path           string         `json:"path"`
	RelPath        string         `json:"rel_path"`
	RepoID         string         `json:"repo_id"`
	RepoName       string         `json:"repo_name"`
	Type           string         `json:"type"` // "markdown" | "html" | "code" | "binary"
	Content        string         `json:"content,omitempty"`
	Frontmatter    map[string]any `json:"frontmatter,omitempty"`
	RawFrontmatter string         `json:"raw_frontmatter,omitempty"`
	Size           int64          `json:"size"`
	Lines          int            `json:"lines"`
	ModTime        int64          `json:"mod_time"`
	RoutePrefix    string         `json:"route_prefix"`
}

type DocMetaEntry struct {
	ModTime      int64
	Size         int64
	DisplayTitle string
	FMName       string
	FMTitle      string
	H1           string
	Tags         []string
	IsSkill      bool
	SkillName    string
}

type CachedTreeStats struct {
	DocCount        int
	SkillCount      int
	LatestModTime   int64
	RecentNonMeta   []*TreeNode
	RecentMeta      []*TreeNode
	RecentNonSkill  []*TreeNode
	RecentSkillMeta []*TreeNode
}

type CachedTree struct {
	Root      *TreeNode
	JSONBytes []byte
	ETag      string
	ModTime   time.Time
	Stats     CachedTreeStats
	DocMeta   map[string]DocMetaEntry
}

const (
	maxDocCacheEntries = 500
	maxDocCacheBytes   = 64 * 1024 * 1024 // 64MB 硬上限，防止大文档撑爆堆内存
)

type CachedDoc struct {
	Resp      *FileContentResponse
	JSONBytes []byte
	ModTime   int64
	ModNano   int64
	Size      int64
	MemBytes  int64
	ETag      string
}

type RepoManager struct {
	ctx               context.Context
	repos             []RepoConfig
	sortedRepos       []RepoConfig
	treeCache         map[string]*CachedTree
	treeGroup         singleflight.Group
	docCache          *simplelru.LRU[string, *CachedDoc]
	docCacheBytes     int64
	docCacheMu        sync.Mutex
	cacheMu           sync.RWMutex
	watcher           *RepoWatcher
	swrTTL            time.Duration
	watchedTTL        time.Duration
	hideAgentMetaDirs bool
}

func NewRepoManager(repos []RepoConfig) *RepoManager {
	return newRepoManagerWithOptions(context.Background(), repos, false)
}

func NewRepoManagerWithContext(ctx context.Context, repos []RepoConfig) *RepoManager {
	return newRepoManagerWithOptions(ctx, repos, false)
}

func newRepoManagerWithOptions(ctx context.Context, repos []RepoConfig, hideAgentMetaDirs bool) *RepoManager {
	if ctx == nil {
		ctx = context.Background()
	}
	sorted := make([]RepoConfig, len(repos))
	copy(sorted, repos)
	sort.Slice(sorted, func(i, j int) bool {
		return len(sorted[i].RoutePrefix) > len(sorted[j].RoutePrefix)
	})

	rm := &RepoManager{
		ctx:               ctx,
		repos:             repos,
		sortedRepos:       sorted,
		treeCache:         make(map[string]*CachedTree),
		swrTTL:            time.Duration(defaultTreeSWRSeconds) * time.Second,
		watchedTTL:        defaultWatchedTreeTTL,
		hideAgentMetaDirs: hideAgentMetaDirs,
	}
	lruCache, _ := simplelru.NewLRU[string, *CachedDoc](maxDocCacheEntries, func(_ string, doc *CachedDoc) {
		if doc != nil {
			rm.docCacheBytes -= doc.MemBytes
			if rm.docCacheBytes < 0 {
				rm.docCacheBytes = 0
			}
		}
	})
	rm.docCache = lruCache

	// 启动后台静默异步预热所有仓库树（响应停机上下文取消，避免测试或停机时泄漏协程）
	go func() {
		timer := time.NewTimer(500 * time.Millisecond)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		for _, r := range repos {
			if ctx.Err() != nil {
				return
			}
			if isUtilityRepoRole(r.Role) {
				continue
			}
			_, _ = rm.GetCachedTree(r.ID, true)
		}
	}()

	return rm
}

// StartWatcher 启用预算制 fsnotify 实时目录监听与按需 SWR 双轨保鲜策略（同步注册，适合测试与显式等待场景）
func (rm *RepoManager) StartWatcher(cfg WatchConfig, onEvent func(repoID, reason string)) {
	rm.startWatcherWithMode(cfg, onEvent, false)
}

// StartWatcherAsync 后台异步注册目录监听，服务端口毫秒级立即监听，注册完成前自动以 SWR 兜底
func (rm *RepoManager) StartWatcherAsync(cfg WatchConfig, onEvent func(repoID, reason string)) {
	rm.startWatcherWithMode(cfg, onEvent, true)
}

func (rm *RepoManager) startWatcherWithMode(cfg WatchConfig, onEvent func(repoID, reason string), asyncRegister bool) {
	if rm == nil {
		return
	}
	if cfg.SWRSeconds > 0 {
		rm.cacheMu.Lock()
		rm.swrTTL = time.Duration(cfg.SWRSeconds) * time.Second
		rm.cacheMu.Unlock()
	}
	w := NewRepoWatcherWithOptions(rm.ctx, rm, cfg, onEvent, asyncRegister)
	rm.cacheMu.Lock()
	old := rm.watcher
	rm.watcher = w
	rm.cacheMu.Unlock()
	if old != nil {
		old.Close()
	}
}

func (rm *RepoManager) Close() {
	if rm == nil {
		return
	}
	rm.cacheMu.Lock()
	w := rm.watcher
	rm.watcher = nil
	rm.cacheMu.Unlock()
	if w != nil {
		w.Close()
	}
}

func (rm *RepoManager) IsRepoWatched(repoID string) bool {
	if rm == nil {
		return false
	}
	rm.cacheMu.RLock()
	w := rm.watcher
	rm.cacheMu.RUnlock()
	return w != nil && w.IsRepoWatched(repoID)
}

func (rm *RepoManager) WatcherStats() (activeWatches int, modes map[string]string) {
	if rm == nil {
		return 0, map[string]string{}
	}
	rm.cacheMu.RLock()
	w := rm.watcher
	rm.cacheMu.RUnlock()
	if w != nil {
		return w.Stats()
	}
	modes = make(map[string]string, len(rm.repos))
	for _, r := range rm.repos {
		modes[r.ID] = "swr"
	}
	return 0, modes
}

func (rm *RepoManager) CacheStats() (docEntries int, docBytes int64, treeRepos int) {
	rm.docCacheMu.Lock()
	if rm.docCache != nil {
		docEntries = rm.docCache.Len()
	}
	docBytes = rm.docCacheBytes
	rm.docCacheMu.Unlock()

	rm.cacheMu.RLock()
	treeRepos = len(rm.treeCache)
	rm.cacheMu.RUnlock()
	return docEntries, docBytes, treeRepos
}

func (rm *RepoManager) GetRepoByID(id string) (*RepoConfig, error) {
	for i := range rm.repos {
		if rm.repos[i].ID == id {
			return &rm.repos[i], nil
		}
	}
	return nil, fmt.Errorf("repository %s not found", id)
}

func (rm *RepoManager) FindRepoByRoute(urlPath string) (*RepoConfig, string, error) {
	cleanURL := "/" + strings.Trim(urlPath, "/")

	for i := range rm.sortedRepos {
		r := &rm.sortedRepos[i]
		prefix := "/" + strings.Trim(r.RoutePrefix, "/")
		if prefix == "/" {
			return r, strings.TrimPrefix(cleanURL, "/"), nil
		}
		if prefix == cleanURL {
			return r, "", nil
		}
		if strings.HasPrefix(cleanURL, prefix+"/") {
			rel := strings.TrimPrefix(cleanURL, prefix+"/")
			return r, rel, nil
		}
	}

	if len(rm.repos) > 0 {
		return &rm.repos[0], strings.TrimPrefix(cleanURL, "/"), nil
	}

	return nil, "", errors.New("no matching repository found")
}

func buildIncludeMap(includes []string) map[string]bool {
	if len(includes) == 0 {
		return nil
	}
	m := make(map[string]bool, len(includes))
	for _, inc := range includes {
		clean := strings.Trim(filepath.ToSlash(filepath.Clean(filepath.FromSlash(inc))), "/")
		if clean == "" || clean == "." {
			continue
		}
		valid := true
		for _, part := range strings.Split(clean, "/") {
			if part == "" || part == "." || part == ".." || strings.HasPrefix(part, ".") {
				valid = false
				break
			}
		}
		if valid {
			m[clean] = true
		}
	}
	if len(m) == 0 {
		return nil
	}
	return m
}

func isGloballyIgnoredDirWithPolicy(name, relSlash string, includeMap map[string]bool, allowAgentHidden bool) bool {
	if strings.HasPrefix(name, ".") {
		return !(allowAgentHidden && isAllowedHiddenDirName(name))
	}
	if ignoredDirNames[name] {
		return !includeMap[relSlash]
	}
	return false
}

func isGloballyIgnoredDir(name, relSlash string, includeMap map[string]bool) bool {
	return isGloballyIgnoredDirWithPolicy(name, relSlash, includeMap, true)
}

func isPathPermitted(repo *RepoConfig, cleanRel string) error {
	return isPathPermittedWithPolicy(repo, cleanRel, true)
}

func isPathPermittedWithPolicy(repo *RepoConfig, cleanRel string, allowAgentHidden bool) error {
	norm := filepath.ToSlash(cleanRel)
	includeMap := buildIncludeMap(repo.IncludeDirs)
	parts := strings.Split(norm, "/")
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
		if strings.HasPrefix(part, ".") {
			if !allowAgentHidden || !isAllowedHiddenDirName(part) {
				return errors.New("access to hidden file or directory is forbidden")
			}
		}
		if isGloballyIgnoredDirWithPolicy(part, cur, includeMap, allowAgentHidden) {
			return fmt.Errorf("access to restricted directory '%s' is forbidden", part)
		}
	}

	// 检查仓库配置中的忽略目录列表
	for _, ign := range repo.IgnoreDirs {
		cleanIgn := filepath.ToSlash(filepath.Clean(filepath.FromSlash(ign)))
		cleanIgn = strings.Trim(cleanIgn, "/")
		if cleanIgn == "" {
			continue
		}
		if norm == cleanIgn || strings.HasPrefix(norm, cleanIgn+"/") {
			return errors.New("access to ignored directory is forbidden")
		}
	}
	return nil
}

func (rm *RepoManager) SafeResolve(repo *RepoConfig, relPath string) (string, error) {
	if strings.Contains(relPath, "\x00") {
		return "", errors.New("invalid path: null byte detected")
	}
	cleanRel := filepath.Clean(filepath.FromSlash(relPath))
	if strings.HasPrefix(cleanRel, "..") || strings.HasPrefix(cleanRel, "/") || filepath.IsAbs(cleanRel) {
		return "", errors.New("invalid path: path traversal detected")
	}

	allowAgentHidden := !rm.hideAgentMetaDirs
	// 深度安全防护：禁止访问隐藏文件/目录（如 .git, .env；仅按策略放行 .agents/.agent）以及受保护/配置忽略的敏感目录
	if err := isPathPermittedWithPolicy(repo, cleanRel, allowAgentHidden); err != nil {
		return "", err
	}

	absPath := filepath.Join(repo.Path, cleanRel)
	realRepo, err := filepath.EvalSymlinks(repo.Path)
	if err != nil {
		realRepo, _ = filepath.Abs(repo.Path)
	}
	realRepo = filepath.Clean(realRepo)

	// 严格拦截仓库内部任何符号链接（文件或中间目录），与 scanDirectory/watcher/export 保持同一安全边界
	if cleanRel != "." && cleanRel != "" {
		cur := realRepo
		for _, part := range strings.Split(filepath.ToSlash(cleanRel), "/") {
			if part == "" || part == "." {
				continue
			}
			cur = filepath.Join(cur, part)
			lInfo, lErr := os.Lstat(cur)
			if lErr != nil {
				break
			}
			if lInfo.Mode()&os.ModeSymlink != 0 {
				return "", errors.New("security check failed: symlinks inside repository are forbidden")
			}
			if strings.HasPrefix(part, ".") && !lInfo.IsDir() {
				return "", errors.New("access to hidden file is forbidden")
			}
		}
	}

	realTarget, err := filepath.EvalSymlinks(absPath)
	if err != nil {
		// 目标路径尚不存在时，逐级向上查找最近存在的物理祖先目录并校验是否逃逸仓库
		ancestor := absPath
		for {
			parent := filepath.Dir(ancestor)
			if parent == ancestor || parent == "." || parent == "/" {
				break
			}
			realParent, pErr := filepath.EvalSymlinks(parent)
			if pErr == nil {
				if realParent != realRepo && !strings.HasPrefix(realParent, realRepo+string(filepath.Separator)) {
					return "", errors.New("security check failed: parent directory is outside repository root")
				}
				break
			}
			ancestor = parent
		}
		return absPath, nil
	}

	realTarget = filepath.Clean(realTarget)
	if realTarget != realRepo && !strings.HasPrefix(realTarget, realRepo+string(filepath.Separator)) {
		return "", errors.New("security check failed: target is outside repository root")
	}

	if realRel, rErr := filepath.Rel(realRepo, realTarget); rErr == nil {
		if err := isPathPermittedWithPolicy(repo, realRel, allowAgentHidden); err != nil {
			return "", err
		}
	}

	return realTarget, nil
}

func (rm *RepoManager) InvalidateCache(repoID string) {
	rm.cacheMu.Lock()
	delete(rm.treeCache, repoID)
	rm.cacheMu.Unlock()

	rm.docCacheMu.Lock()
	prefix := repoID + ":"
	for _, k := range rm.docCache.Keys() {
		if strings.HasPrefix(k, prefix) {
			rm.docCache.Remove(k)
		}
	}
	if rm.docCache.Len() == 0 {
		rm.docCacheBytes = 0
	}
	rm.docCacheMu.Unlock()
}

func (rm *RepoManager) GetCachedTree(repoID string, forceRefresh bool) (*CachedTree, error) {
	repo, err := rm.GetRepoByID(repoID)
	if err != nil {
		return nil, err
	}

	rm.cacheMu.RLock()
	cached, ok := rm.treeCache[repoID]
	swrTTL := rm.swrTTL
	watchedTTL := rm.watchedTTL
	rm.cacheMu.RUnlock()

	if swrTTL <= 0 {
		swrTTL = time.Duration(defaultTreeSWRSeconds) * time.Second
	}
	if watchedTTL <= 0 {
		watchedTTL = defaultWatchedTreeTTL
	}

	if ok && !forceRefresh {
		age := time.Since(cached.ModTime)
		if rm.IsRepoWatched(repoID) {
			// fsnotify 已纳管仓库：日常靠事件 1.5s 秒级驱动刷新，30 分钟长保鲜作安全兜底
			if age < watchedTTL {
				return cached, nil
			}
		} else {
			// 降级仓 / 网络盘：按需 SWR —— 60s 内直接命中；超 60s 0ms 返回旧树并后台单飞静默重建（空载 0 轮询）
			if age < swrTTL {
				return cached, nil
			}
			if age < 2*time.Hour {
				go func() {
					if rm.ctx != nil && rm.ctx.Err() != nil {
						return
					}
					_, _ = rm.RefreshTreeNow(repoID)
				}()
				return cached, nil
			}
		}
	}
	if ok && forceRefresh && time.Since(cached.ModTime) < 5*time.Second {
		return cached, nil
	}

	return rm.scanAndStoreTree(repo, forceRefresh, swrTTL, watchedTTL, false)
}

// RefreshTreeNow 立即绕过 5 秒人工点击防抖重建目录树（仍受 singleflight 合并保护），供 fsnotify 与后台 SWR 调用
func (rm *RepoManager) RefreshTreeNow(repoID string) (*CachedTree, error) {
	repo, err := rm.GetRepoByID(repoID)
	if err != nil {
		return nil, err
	}
	return rm.scanAndStoreTree(repo, true, 0, 0, true)
}

func (rm *RepoManager) scanAndStoreTree(repo *RepoConfig, forceRefresh bool, swrTTL, watchedTTL time.Duration, bypassDebounce bool) (*CachedTree, error) {
	// 官方 singleflight 单飞合并：同一仓库并发触发全树扫描时复用同一轮扫描结果，防 I/O 惊群与 panic 死锁
	v, scanErr, _ := rm.treeGroup.Do(repo.ID, func() (any, error) {
		rm.cacheMu.RLock()
		c, exists := rm.treeCache[repo.ID]
		rm.cacheMu.RUnlock()
		if exists && !bypassDebounce {
			age := time.Since(c.ModTime)
			if !forceRefresh {
				if (rm.IsRepoWatched(repo.ID) && age < watchedTTL) || (!rm.IsRepoWatched(repo.ID) && age < swrTTL) {
					return c, nil
				}
			} else if age < 5*time.Second {
				return c, nil
			}
		}

		ignoreMap := buildIgnoreMap(repo.IgnoreDirs)
		includeMap := buildIncludeMap(repo.IncludeDirs)

		rootNode, sErr := rm.scanDirectory(repo.Path, "", 0, maxTreeScanDepth, ignoreMap, includeMap)
		if sErr != nil {
			if exists {
				return c, nil
			}
			return nil, sErr
		}
		rootNode.Name = repo.Name

		jsonBytes, mErr := json.Marshal(rootNode)
		if mErr != nil {
			if exists {
				return c, nil
			}
			return nil, mErr
		}

		// 纯内容哈希作为 ETag，目录树未变化时保持 ETag 稳定命中 304
		h := sha256.Sum256(jsonBytes)
		etag := fmt.Sprintf(`"w_%x"`, h[:12])

		var prevMeta map[string]DocMetaEntry
		if exists && c != nil {
			prevMeta = c.DocMeta
		}
		stats, docMeta := buildTreeStatsAndMeta(repo, rootNode, prevMeta)

		newCached := &CachedTree{
			Root:      rootNode,
			JSONBytes: jsonBytes,
			ETag:      etag,
			ModTime:   time.Now(),
			Stats:     stats,
			DocMeta:   docMeta,
		}

		rm.cacheMu.Lock()
		rm.treeCache[repo.ID] = newCached
		rm.cacheMu.Unlock()

		return newCached, nil
	})
	if scanErr != nil {
		return nil, scanErr
	}
	return v.(*CachedTree), nil
}

func buildTreeStatsAndMeta(repo *RepoConfig, root *TreeNode, prevMeta map[string]DocMetaEntry) (CachedTreeStats, map[string]DocMetaEntry) {
	var stats CachedTreeStats
	if root == nil {
		return stats, nil
	}
	isUtil := isUtilityRepoRole(repo.Role)
	var docMeta map[string]DocMetaEntry
	if !isUtil {
		docMeta = make(map[string]DocMetaEntry)
	}

	var maxNonMeta int64
	var maxAny int64
	var agentSkillEntries int
	var agentSkillDocs int

	var walk func(n *TreeNode, underTopAgentDir bool)
	walk = func(n *TreeNode, underTopAgentDir bool) {
		if n == nil {
			return
		}
		if !n.IsDir {
			if isSummaryDocExt(n.Ext) {
				stats.DocCount++
				if n.ModTime > maxAny {
					maxAny = n.ModTime
				}
				if !isMetaDocPath(n.Path) && n.ModTime > maxNonMeta {
					maxNonMeta = n.ModTime
				}
			}
			if underTopAgentDir && isAgentSkillDocExt(n.Ext) {
				agentSkillDocs++
				if isSkillDocFilename(n.Name) {
					agentSkillEntries++
				}
			}
			if isMarkdownExt(n.Ext) {
				if isMetaDocPath(n.Path) {
					stats.RecentMeta = append(stats.RecentMeta, n)
				} else {
					stats.RecentNonMeta = append(stats.RecentNonMeta, n)
				}
				if isAgentMetaDirPath(n.Path) || isSkillDocFilename(n.Name) {
					stats.RecentSkillMeta = append(stats.RecentSkillMeta, n)
				} else {
					stats.RecentNonSkill = append(stats.RecentNonSkill, n)
				}
				if docMeta != nil {
					if prev, ok := prevMeta[n.Path]; ok && prev.ModTime == n.ModTime && prev.Size == n.Size {
						docMeta[n.Path] = prev
					} else {
						absPath := filepath.Join(repo.Path, filepath.FromSlash(n.Path))
						fmName, fmTitle, h1, tags := extractMarkdownHeadMeta(absPath)
						isSkill := isSkillDocFilename(n.Name)
						skillName := ""
						if isSkill {
							skillName = fmName
							if skillName == "" {
								skillName = deriveSkillDisplayName(n.Path)
							}
						}
						displayTitle := ""
						switch {
						case isSkill && skillName != "":
							displayTitle = skillName
						case fmTitle != "":
							displayTitle = fmTitle
						case h1 != "":
							displayTitle = h1
						}
						docMeta[n.Path] = DocMetaEntry{
							ModTime:      n.ModTime,
							Size:         n.Size,
							DisplayTitle: displayTitle,
							FMName:       fmName,
							FMTitle:      fmTitle,
							H1:           h1,
							Tags:         tags,
							IsSkill:      isSkill,
							SkillName:    skillName,
						}
					}
				}
			}
			return
		}
		for _, child := range n.Children {
			if child == nil {
				continue
			}
			childUnderAgent := underTopAgentDir
			if n == root && child.IsDir && isAllowedHiddenDirName(child.Name) {
				childUnderAgent = true
			}
			walk(child, childUnderAgent)
		}
	}

	walk(root, false)

	if maxNonMeta > 0 {
		stats.LatestModTime = maxNonMeta
	} else {
		stats.LatestModTime = maxAny
	}
	if agentSkillEntries > 0 {
		stats.SkillCount = agentSkillEntries
	} else {
		stats.SkillCount = agentSkillDocs
	}

	sortDesc := func(list []*TreeNode) {
		sort.Slice(list, func(i, j int) bool {
			return list[i].ModTime > list[j].ModTime
		})
	}
	sortDesc(stats.RecentNonMeta)
	sortDesc(stats.RecentMeta)
	sortDesc(stats.RecentNonSkill)
	sortDesc(stats.RecentSkillMeta)
	return stats, docMeta
}

func (rm *RepoManager) GetTree(repoID string, forceRefresh bool) (*TreeNode, error) {
	cached, err := rm.GetCachedTree(repoID, forceRefresh)
	if err != nil {
		return nil, err
	}
	return cached.Root, nil
}

func (rm *RepoManager) scanDirectory(realRoot, relPath string, currentDepth, maxDepth int, ignoreMap, includeMap map[string]bool) (*TreeNode, error) {
	if currentDepth > maxDepth {
		return nil, nil
	}

	currentAbs := filepath.Join(realRoot, relPath)
	info, err := os.Stat(currentAbs)
	if err != nil {
		return nil, err
	}

	node := &TreeNode{
		Name:    info.Name(),
		Path:    filepath.ToSlash(relPath),
		IsDir:   info.IsDir(),
		ModTime: info.ModTime().Unix(),
		Size:    info.Size(),
		Ext:     strings.ToLower(filepath.Ext(info.Name())),
	}

	if !info.IsDir() {
		// 非目录且不在允许白名单内的杂质文件，直接过滤
		if !isAllowedDocFile(node.Name, node.Ext) {
			return nil, nil
		}
		return node, nil
	}

	// 仅浅层目录检查是否独立 git 仓库，消除深层数千次 stat
	if currentDepth <= 2 {
		gitPath := filepath.Join(currentAbs, ".git")
		if _, gErr := os.Stat(gitPath); gErr == nil {
			node.IsRepo = true
		}
	}

	entries, err := os.ReadDir(currentAbs)
	if err != nil {
		return node, nil
	}

	var children []*TreeNode
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			if rm.hideAgentMetaDirs || !entry.IsDir() || !isAllowedHiddenDirName(name) {
				continue
			}
		}

		childRel := filepath.Join(relPath, name)
		cleanChildRel := filepath.ToSlash(filepath.Clean(childRel))
		cleanChildRel = strings.Trim(cleanChildRel, "/")

		if isGloballyIgnoredDirWithPolicy(name, cleanChildRel, includeMap, !rm.hideAgentMetaDirs) || ignoreMap[cleanChildRel] {
			continue
		}

		if !entry.IsDir() {
			// 安全边界：跳过所有符号链接，杜绝目录树与全文检索跟随软链越权读取仓库外文件
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			ext := strings.ToLower(filepath.Ext(name))
			if !isAllowedDocFile(name, ext) {
				continue
			}
			fInfo, fErr := entry.Info()
			if fErr != nil {
				continue
			}
			children = append(children, &TreeNode{
				Name:    name,
				Path:    cleanChildRel,
				IsDir:   false,
				ModTime: fInfo.ModTime().Unix(),
				Size:    fInfo.Size(),
				Ext:     ext,
			})
			continue
		}

		// 安全边界：同样跳过符号链接目录，防止软链逃逸或循环引用
		if entry.Type()&os.ModeSymlink != 0 {
			continue
		}

		childNode, err := rm.scanDirectory(realRoot, childRel, currentDepth+1, maxDepth, ignoreMap, includeMap)
		if err != nil || childNode == nil {
			continue
		}
		children = append(children, childNode)
	}

	// 如果非根目录且过滤后该目录下无任何有效文档或子目录，剔除空目录
	if currentDepth > 0 && len(children) == 0 {
		return nil, nil
	}

	// 排序：目录在前，Agent 技能隐藏目录（.agents/.agent）沉底排在普通目录之后
	sort.Slice(children, func(i, j int) bool {
		if children[i].IsDir != children[j].IsDir {
			return children[i].IsDir
		}
		if children[i].IsDir {
			iAgent := isAllowedHiddenDirName(children[i].Name)
			jAgent := isAllowedHiddenDirName(children[j].Name)
			if iAgent != jAgent {
				return !iAgent
			}
		}
		return naturalLess(children[i].Name, children[j].Name)
	})

	node.Children = children
	return node, nil
}

// GetRecentFiles 提取当前仓库（或 repoID=="all" 时跨全部非 utility 仓库去重）最近修改/生成的 Markdown 文档
func (rm *RepoManager) GetRecentFiles(repoID string, limit int) ([]RecentFileInfo, error) {
	if limit <= 0 {
		limit = 10
	}

	type recentCandidate struct {
		node *TreeNode
		repo *RepoConfig
	}

	var targetRepos []*RepoConfig
	if repoID == "all" {
		for i := range rm.repos {
			if !isUtilityRepoRole(rm.repos[i].Role) {
				targetRepos = append(targetRepos, &rm.repos[i])
			}
		}
		if len(targetRepos) == 0 {
			for i := range rm.repos {
				targetRepos = append(targetRepos, &rm.repos[i])
			}
		}
		// 按物理根路径深度降序排序，跨库去重时专属子仓优先于父级聚合仓
		sort.SliceStable(targetRepos, func(i, j int) bool {
			return len(resolveCanonicalDir(targetRepos[i].Path)) > len(resolveCanonicalDir(targetRepos[j].Path))
		})
	} else {
		repo, err := rm.GetRepoByID(repoID)
		if err != nil {
			return nil, err
		}
		targetRepos = append(targetRepos, repo)
	}

	seenRealPaths := make(map[string]struct{})
	var nonMetaFiles []recentCandidate
	var metaFiles []recentCandidate

	for _, repo := range targetRepos {
		cached, err := rm.GetCachedTree(repo.ID, false)
		if err != nil {
			if repoID == "all" {
				continue
			}
			return nil, err
		}
		if cached == nil || cached.Root == nil {
			continue
		}

		if repoID == "all" {
			for _, n := range cached.Stats.RecentNonMeta {
				realKey := filepath.Clean(filepath.Join(repo.Path, filepath.FromSlash(n.Path)))
				if _, dup := seenRealPaths[realKey]; dup {
					continue
				}
				seenRealPaths[realKey] = struct{}{}
				nonMetaFiles = append(nonMetaFiles, recentCandidate{node: n, repo: repo})
			}
			if len(nonMetaFiles) == 0 {
				for _, n := range cached.Stats.RecentMeta {
					realKey := filepath.Clean(filepath.Join(repo.Path, filepath.FromSlash(n.Path)))
					if _, dup := seenRealPaths[realKey]; dup {
						continue
					}
					seenRealPaths[realKey] = struct{}{}
					metaFiles = append(metaFiles, recentCandidate{node: n, repo: repo})
				}
			}
		} else {
			for _, n := range cached.Stats.RecentNonSkill {
				nonMetaFiles = append(nonMetaFiles, recentCandidate{node: n, repo: repo})
			}
			if len(nonMetaFiles) == 0 {
				for _, n := range cached.Stats.RecentSkillMeta {
					metaFiles = append(metaFiles, recentCandidate{node: n, repo: repo})
				}
			}
		}
	}

	chosen := nonMetaFiles
	if len(chosen) == 0 {
		chosen = metaFiles
	}

	// 按修改时间降序排序
	sort.Slice(chosen, func(i, j int) bool {
		return chosen[i].node.ModTime > chosen[j].node.ModTime
	})

	if len(chosen) > limit {
		chosen = chosen[:limit]
	}

	results := make([]RecentFileInfo, 0, len(chosen))
	for _, item := range chosen {
		f := item.node
		repo := item.repo
		cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
		cleanRel := strings.TrimPrefix(f.Path, "/")
		fullRoute := cleanPrefix + "/" + cleanRel
		if cleanPrefix == "/" {
			fullRoute = "/" + cleanRel
		}
		results = append(results, RecentFileInfo{
			Name:      f.Name,
			Path:      f.Path,
			FullRoute: fullRoute,
			ModTime:   f.ModTime,
			Size:      f.Size,
			RepoID:    repo.ID,
			RepoName:  repo.Name,
		})
	}

	return results, nil
}

// deduplicatePathSegments 消除相对路径中相邻重复的目录段，例如 a/b/b/c.md -> a/b/c.md
func deduplicatePathSegments(pathStr string) string {
	parts := strings.Split(filepath.ToSlash(pathStr), "/")
	var dedup []string
	for _, p := range parts {
		if p == "" || p == "." {
			continue
		}
		if len(dedup) > 0 && dedup[len(dedup)-1] == p {
			continue
		}
		dedup = append(dedup, p)
	}
	return strings.Join(dedup, "/")
}

func (rm *RepoManager) GetCachedFile(repo *RepoConfig, relPath string) (*CachedDoc, error) {
	normRel := filepath.ToSlash(filepath.Clean(filepath.FromSlash(relPath)))
	normRel = strings.TrimPrefix(normRel, "/")
	if normRel != "" && normRel != "." {
		relPath = normRel
	}
	absPath, err := rm.SafeResolve(repo, relPath)
	if err != nil {
		return nil, err
	}

	info, statErr := os.Stat(absPath)
	if statErr != nil {
		// 1. 容错：尝试追加 .md 扩展名查找（强制复查 SafeResolve 杜绝软链逃逸）
		candRel := relPath + ".md"
		if candAbs, cResolveErr := rm.SafeResolve(repo, candRel); cResolveErr == nil {
			if cInfo, cErr := os.Stat(candAbs); cErr == nil && !cInfo.IsDir() {
				absPath = candAbs
				info = cInfo
				relPath = candRel
				statErr = nil
			}
		}
	}

	// 2. 容错：若路径存在重复目录层级（如 a/b/b/c），尝试去重后解析
	if statErr != nil {
		dedupRel := deduplicatePathSegments(relPath)
		if dedupRel != relPath {
			if dAbs, dErr := rm.SafeResolve(repo, dedupRel); dErr == nil {
				if dInfo, sErr := os.Stat(dAbs); sErr == nil {
					absPath = dAbs
					info = dInfo
					relPath = dedupRel
					statErr = nil
				}
			}
			if statErr != nil {
				if dMdAbs, mdResolveErr := rm.SafeResolve(repo, dedupRel+".md"); mdResolveErr == nil {
					if dMdInfo, mdErr := os.Stat(dMdAbs); mdErr == nil && !dMdInfo.IsDir() {
						absPath = dMdAbs
						info = dMdInfo
						relPath = dedupRel + ".md"
						statErr = nil
					}
				}
			}
		}
	}

	if statErr != nil {
		return nil, fmt.Errorf("file not found: %w", statErr)
	}

	// 3. 目录智能回退：若目标为目录，自动索引其下的 README.md 或 index.md（同样强制复查 SafeResolve）
	if info.IsDir() {
		candidates := []string{"README.md", "index.md", "readme.md", "Index.md"}
		found := false
		for _, cand := range candidates {
			candRel := filepath.ToSlash(filepath.Join(relPath, cand))
			candPath, cResolveErr := rm.SafeResolve(repo, candRel)
			if cResolveErr != nil {
				continue
			}
			if cInfo, cErr := os.Stat(candPath); cErr == nil && !cInfo.IsDir() {
				absPath = candPath
				info = cInfo
				relPath = candRel
				found = true
				break
			}
		}
		if !found {
			return nil, errors.New("target is a directory without README.md or index.md")
		}
	}

	ext := strings.ToLower(filepath.Ext(info.Name()))
	if !isAllowedDocFile(info.Name(), ext) {
		return nil, errors.New("file type not allowed for preview")
	}

	if ext == ".pdf" {
		if info.Size() > 50*1024*1024 {
			return nil, errors.New("file is too large to preview (>50MB)")
		}
		modTime := info.ModTime().Unix()
		modNano := info.ModTime().UnixNano()
		size := info.Size()
		resp := &FileContentResponse{
			Path:        filepath.ToSlash(filepath.Join(repo.RoutePrefix, relPath)),
			RelPath:     filepath.ToSlash(relPath),
			RepoID:      repo.ID,
			RepoName:    repo.Name,
			Type:        "pdf",
			Content:     "",
			Size:        size,
			Lines:       0,
			ModTime:     modTime,
			RoutePrefix: repo.RoutePrefix,
		}
		jsonBytes, mErr := json.Marshal(resp)
		if mErr != nil {
			return nil, mErr
		}
		etag := fmt.Sprintf(`"doc_%x_%x"`, modNano, size)
		return &CachedDoc{
			Resp:      resp,
			JSONBytes: jsonBytes,
			ModTime:   modTime,
			ModNano:   modNano,
			Size:      size,
			MemBytes:  int64(len(jsonBytes)),
			ETag:      etag,
		}, nil
	}

	if info.Size() > 10*1024*1024 {
		return nil, errors.New("file is too large to preview (>10MB)")
	}

	cacheKey := repo.ID + ":" + filepath.ToSlash(relPath)
	modTime := info.ModTime().Unix()
	modNano := info.ModTime().UnixNano()
	size := info.Size()

	rm.docCacheMu.Lock()
	cached, ok := rm.docCache.Get(cacheKey)
	rm.docCacheMu.Unlock()

	if ok && cached.ModNano == modNano && cached.Size == size {
		return cached, nil
	}

	data, err := os.ReadFile(absPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read file: %w", err)
	}

	fileType := detectFileType(info.Name(), ext)
	contentStr := string(data)
	lines := strings.Count(contentStr, "\n") + 1

	var fm map[string]any
	var rawFm string
	if fileType == "markdown" {
		fm, rawFm, _ = parseMarkdownFrontmatter(contentStr)
	}

	docFullRoute := "/" + strings.Trim(repo.RoutePrefix, "/") + "/" + strings.TrimPrefix(filepath.ToSlash(relPath), "/")
	if strings.Trim(repo.RoutePrefix, "/") == "" {
		docFullRoute = "/" + strings.TrimPrefix(filepath.ToSlash(relPath), "/")
	}

	resp := &FileContentResponse{
		Path:           docFullRoute,
		RelPath:        filepath.ToSlash(relPath),
		RepoID:         repo.ID,
		RepoName:       repo.Name,
		Type:           fileType,
		Content:        contentStr,
		Frontmatter:    fm,
		RawFrontmatter: rawFm,
		Size:           size,
		Lines:          lines,
		ModTime:        modTime,
		RoutePrefix:    repo.RoutePrefix,
	}

	jsonBytes, err := json.Marshal(resp)
	if err != nil {
		return nil, err
	}

	etag := fmt.Sprintf(`"doc_%x_%x"`, modNano, size)
	memBytes := int64(len(jsonBytes) + len(resp.Content))
	newCached := &CachedDoc{
		Resp:      resp,
		JSONBytes: jsonBytes,
		ModTime:   modTime,
		ModNano:   modNano,
		Size:      size,
		MemBytes:  memBytes,
		ETag:      etag,
	}

	rm.docCacheMu.Lock()
	if old, exists := rm.docCache.Peek(cacheKey); exists && old != nil {
		rm.docCacheBytes -= old.MemBytes
	}
	rm.docCache.Add(cacheKey, newCached)
	rm.docCacheBytes += memBytes
	// 真正 O(1) LRU 按字节预算从最久未访问条目开始淘汰，绝不随机误删热点文档
	for rm.docCacheBytes > maxDocCacheBytes && rm.docCache.Len() > 1 {
		if _, _, evicted := rm.docCache.RemoveOldest(); !evicted {
			break
		}
	}
	if rm.docCacheBytes < 0 {
		rm.docCacheBytes = 0
	}
	rm.docCacheMu.Unlock()

	return newCached, nil
}

func (rm *RepoManager) ReadFile(repo *RepoConfig, relPath string) (*FileContentResponse, error) {
	cached, err := rm.GetCachedFile(repo, relPath)
	if err != nil {
		return nil, err
	}
	return cached.Resp, nil
}

func detectFileType(name, ext string) string {
	switch ext {
	case ".md", ".markdown", ".mdown":
		return "markdown"
	case ".html", ".htm":
		return "html"
	case ".pdf":
		return "pdf"
	case ".py", ".sh", ".bash", ".zsh", ".json", ".yaml", ".yml", ".go", ".rs",
		".js", ".ts", ".css", ".sql", ".toml", ".xml", ".c", ".cpp", ".h",
		".conf", ".ini", ".txt", ".log", ".csv",
		".java", ".kt", ".kts", ".scala", ".proto", ".dockerfile", ".gradle", ".properties":
		return "code"
	default:
		lower := strings.ToLower(name)
		if lower == "dockerfile" || lower == "makefile" || lower == "justfile" {
			return "code"
		}
		return "text"
	}
}
