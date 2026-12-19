package main

import (
	"bufio"
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/sahilm/fuzzy"
)

type SearchResultItem struct {
	RepoID     string `json:"repo_id"`
	RepoName   string `json:"repo_name"`
	Path       string `json:"path"`        // 相对路径
	FullRoute  string `json:"full_route"`  // 前端路由地址，如 /notes/guide.md
	Title      string `json:"title"`       // 提取的 Markdown 标题或文件名
	Snippet    string `json:"snippet"`     // 命中的上下文摘要
	LineNumber int    `json:"line_number"` // 命中行号 (正文检索模式)
	Ext        string `json:"ext"`         // 扩展名
	ModTime    int64  `json:"mod_time"`
	Score      int    `json:"-"`
}

// Search 执行标题/路径快速匹配或正文全文检索
func (rm *RepoManager) Search(repoID string, query string, mode string, limit int) ([]SearchResultItem, error) {
	return rm.SearchContext(context.Background(), repoID, query, mode, limit)
}

// SearchContext 支持透传请求上下文，前端 AbortController 取消或连接断开时立即终止磁盘扫描工作池
func (rm *RepoManager) SearchContext(ctx context.Context, repoID string, query string, mode string, limit int) ([]SearchResultItem, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	q := strings.TrimSpace(query)
	if q == "" {
		return []SearchResultItem{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 40
	}

	var targetRepos []*RepoConfig
	if repoID != "" && repoID != "all" {
		repo, err := rm.GetRepoByID(repoID)
		if err != nil {
			return nil, err
		}
		targetRepos = append(targetRepos, repo)
	} else {
		for i := range rm.repos {
			targetRepos = append(targetRepos, &rm.repos[i])
		}
	}

	if mode == "content" {
		return rm.searchContent(ctx, targetRepos, q, limit)
	}
	return rm.searchTitlesAndPaths(targetRepos, q, limit)
}

// searchTitlesAndPaths 从内存缓存树中毫秒级检索标题与路径（精确/前缀/包含优先 + sahilm/fuzzy 模糊回退）
func (rm *RepoManager) searchTitlesAndPaths(repos []*RepoConfig, query string, limit int) ([]SearchResultItem, error) {
	results := make([]SearchResultItem, 0)
	lowerQ := strings.ToLower(query)
	terms := strings.Fields(lowerQ)
	seenRealPaths := make(map[string]struct{})

	type fuzzyCandidate struct {
		item   SearchResultItem
		target string
	}
	var fuzzyPool []fuzzyCandidate
	enableFuzzy := len([]rune(lowerQ)) >= 2

	buildItem := func(repo *RepoConfig, node *TreeNode, score int) SearchResultItem {
		cleanPath := strings.TrimPrefix(filepath.ToSlash(node.Path), "/")
		cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
		fullRoute := cleanPrefix + "/" + cleanPath
		if cleanPrefix == "/" {
			fullRoute = "/" + cleanPath
		}
		title := node.Name
		rawExt := filepath.Ext(node.Name)
		ext := strings.ToLower(rawExt)
		if rawExt != "" {
			title = strings.TrimSuffix(node.Name, rawExt)
		}
		return SearchResultItem{
			RepoID:    repo.ID,
			RepoName:  repo.Name,
			Path:      cleanPath,
			FullRoute: fullRoute,
			Title:     title,
			Ext:       ext,
			ModTime:   node.ModTime,
			Score:     score,
		}
	}

	// 按物理根路径深度降序排序，确保跨库去重时优先保留专属子仓而非父级聚合仓
	orderedTitleRepos := make([]*RepoConfig, len(repos))
	copy(orderedTitleRepos, repos)
	sort.SliceStable(orderedTitleRepos, func(i, j int) bool {
		return len(resolveCanonicalDir(orderedTitleRepos[i].Path)) > len(resolveCanonicalDir(orderedTitleRepos[j].Path))
	})

	for _, repo := range orderedTitleRepos {
		cached, err := rm.GetCachedTree(repo.ID, false)
		if err != nil || cached == nil || cached.Root == nil {
			continue
		}

		var collect func(node *TreeNode)
		collect = func(node *TreeNode) {
			if node == nil {
				return
			}
			if !node.IsDir {
				realKey := filepath.Clean(filepath.Join(repo.Path, filepath.FromSlash(node.Path)))
				if _, dup := seenRealPaths[realKey]; dup {
					return
				}
				seenRealPaths[realKey] = struct{}{}

				nameLower := strings.ToLower(node.Name)
				pathLower := strings.ToLower(node.Path)

				score := 0
				if nameLower == lowerQ {
					score = 1000 // 文件名完全一致
				} else if strings.HasPrefix(nameLower, lowerQ) {
					score = 800 // 文件名前缀匹配
				} else if strings.Contains(nameLower, lowerQ) {
					score = 600 // 文件名包含
				} else if strings.Contains(pathLower, lowerQ) {
					score = 300 // 路径包含
				} else if len(terms) > 1 {
					allInName := true
					allInPath := true
					for _, t := range terms {
						if !strings.Contains(nameLower, t) {
							allInName = false
						}
						if !strings.Contains(pathLower, t) && !strings.Contains(nameLower, t) {
							allInPath = false
							break
						}
					}
					if allInName {
						score = 500
					} else if allInPath {
						score = 280
					}
				}

				if score > 0 {
					results = append(results, buildItem(repo, node, score))
				} else if enableFuzzy {
					item := buildItem(repo, node, 0)
					fuzzyPool = append(fuzzyPool, fuzzyCandidate{
						item:   item,
						target: item.Title + " " + item.Path,
					})
				}
			}

			for _, child := range node.Children {
				collect(child)
			}
		}

		collect(cached.Root)
	}

	if enableFuzzy && len(fuzzyPool) > 0 && len(results) < limit {
		targets := make([]string, len(fuzzyPool))
		for i, c := range fuzzyPool {
			targets[i] = c.target
		}
		matches := fuzzy.Find(query, targets)
		for _, m := range matches {
			sc := 100 + m.Score
			if sc < 10 {
				sc = 10
			}
			if sc > 250 {
				sc = 250
			}
			item := fuzzyPool[m.Index].item
			item.Score = sc
			results = append(results, item)
		}
	}

	// 按相关度降序、修改时间降序排序
	sort.Slice(results, func(i, j int) bool {
		if results[i].Score != results[j].Score {
			return results[i].Score > results[j].Score
		}
		return results[i].ModTime > results[j].ModTime
	})

	if len(results) > limit {
		results = results[:limit]
	}

	return results, nil
}

type contentSearchCandidate struct {
	repo *RepoConfig
	node *TreeNode
}

// searchContent 按最新修改时间优先 + 并发工作池在白名单文档中扫描正文并评分排序
func (rm *RepoManager) searchContent(parentCtx context.Context, repos []*RepoConfig, query string, limit int) ([]SearchResultItem, error) {
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentCtx, 4*time.Second)
	defer cancel()

	lowerQ := strings.ToLower(query)

	// 按物理根路径深度降序排序，确保跨库去重时优先保留专属子仓而非父级聚合仓
	orderedRepos := make([]*RepoConfig, len(repos))
	copy(orderedRepos, repos)
	sort.SliceStable(orderedRepos, func(i, j int) bool {
		return len(resolveCanonicalDir(orderedRepos[i].Path)) > len(resolveCanonicalDir(orderedRepos[j].Path))
	})

	var candidates []contentSearchCandidate
	seenRealPaths := make(map[string]struct{})
	for _, repo := range orderedRepos {
		cached, err := rm.GetCachedTree(repo.ID, false)
		if err != nil || cached == nil || cached.Root == nil {
			continue
		}

		var collectDocNodes func(node *TreeNode)
		collectDocNodes = func(node *TreeNode) {
			if node == nil {
				return
			}
			if !node.IsDir {
				ext := strings.ToLower(filepath.Ext(node.Name))
				// 仅全文检索文本与代码类白名单（含 Dockerfile/Makefile，跳过二进制 PDF），单文件限制最大 3MB
				if isAllowedDocFile(node.Name, ext) && ext != ".pdf" && node.Size <= 3*1024*1024 {
					// 跨库按物理路径去重（优先保留专属业务仓库结果，避免 all-code 重复扫描）
					realKey := filepath.Clean(filepath.Join(repo.Path, filepath.FromSlash(node.Path)))
					if _, dup := seenRealPaths[realKey]; !dup {
						seenRealPaths[realKey] = struct{}{}
						candidates = append(candidates, contentSearchCandidate{repo: repo, node: node})
					}
				}
			}
			for _, child := range node.Children {
				collectDocNodes(child)
			}
		}
		collectDocNodes(cached.Root)
	}

	// 按最近修改时间倒序扫描，避免字典序靠后仓库/新文章被提前截断饿死
	sort.Slice(candidates, func(i, j int) bool {
		return candidates[i].node.ModTime > candidates[j].node.ModTime
	})

	// 采集上限放宽至 limit*4（最高 200），保证跨仓库相关性排序空间
	maxCollect := limit * 4
	if maxCollect < 80 {
		maxCollect = 80
	}
	if maxCollect > 200 {
		maxCollect = 200
	}

	const numWorkers = 4
	jobs := make(chan contentSearchCandidate, 64)
	var (
		resMu sync.Mutex
		wg    sync.WaitGroup
	)
	results := make([]SearchResultItem, 0)

	worker := func() {
		defer wg.Done()
		for cand := range jobs {
			if ctx.Err() != nil {
				return
			}
			// 安全边界：打开文件前强制通过 SafeResolve 校验，彻底阻止软链或忽略目录穿透
			absPath, err := rm.SafeResolve(cand.repo, cand.node.Path)
			if err != nil {
				continue
			}
			item, found := scanFileForQuery(ctx, cand.repo, cand.node, absPath, lowerQ)
			if !found {
				continue
			}
			resMu.Lock()
			results = append(results, item)
			done := len(results) >= maxCollect
			resMu.Unlock()
			if done {
				cancel()
				return
			}
		}
	}

	wg.Add(numWorkers)
	for i := 0; i < numWorkers; i++ {
		go worker()
	}

FeedLoop:
	for _, cand := range candidates {
		select {
		case <-ctx.Done():
			break FeedLoop
		case jobs <- cand:
		}
	}
	close(jobs)
	wg.Wait()

	if parentCtx.Err() != nil {
		return nil, parentCtx.Err()
	}

	// 优先按匹配相关度（标题/章节 > 正文），其次按最后修改时间排序
	sort.Slice(results, func(i, j int) bool {
		if results[i].Score != results[j].Score {
			return results[i].Score > results[j].Score
		}
		return results[i].ModTime > results[j].ModTime
	})

	if len(results) > limit {
		results = results[:limit]
	}

	return results, nil
}

// scanFileForQuery 快速扫描单个文件并提取命中的上下文行（支持多关键词空格分词 AND 匹配）
func scanFileForQuery(ctx context.Context, repo *RepoConfig, node *TreeNode, absPath string, lowerQ string) (SearchResultItem, bool) {
	f, err := os.Open(absPath)
	if err != nil {
		return SearchResultItem{}, false
	}
	defer f.Close()

	terms := strings.Fields(lowerQ)
	if len(terms) == 0 {
		return SearchResultItem{}, false
	}

	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 64*1024), 1024*1024)
	lineNum := 0
	matchedLine := ""
	matchedLineNum := 0
	bestLineHits := 0
	bestLineIsHeading := false
	bestAnchorTerm := lowerQ
	docTitle := ""
	score := 20

	rawExt := filepath.Ext(node.Name)
	ext := strings.ToLower(rawExt)
	isMarkdown := ext == ".md" || ext == ".markdown" || ext == ".mdown"
	nameLower := strings.ToLower(node.Name)

	seenTerm := make([]bool, len(terms))
	seenCount := 0
	if len(terms) > 1 {
		for i, t := range terms {
			if strings.Contains(nameLower, t) && !seenTerm[i] {
				seenTerm[i] = true
				seenCount++
			}
		}
	}

	for scanner.Scan() {
		if ctx.Err() != nil {
			return SearchResultItem{}, false
		}
		lineNum++
		line := scanner.Text()
		trimmed := strings.TrimSpace(line)
		lowerLine := strings.ToLower(line)
		isHeading := isMarkdown && strings.HasPrefix(trimmed, "#")

		// 提取 Markdown 的首个一级/二级标题作为文章真实标题
		if isMarkdown && docTitle == "" && (strings.HasPrefix(trimmed, "# ") || strings.HasPrefix(trimmed, "## ")) {
			docTitle = strings.TrimSpace(strings.TrimLeft(trimmed, "# "))
		}

		if len(terms) == 1 {
			// 单关键词快速路径
			if matchedLine == "" {
				if strings.Contains(lowerLine, lowerQ) {
					matchedLine = line
					matchedLineNum = lineNum
					bestAnchorTerm = lowerQ
					if isHeading {
						score = 75
					} else {
						score = 50
					}
				}
			}
			if matchedLine != "" && (docTitle != "" || !isMarkdown || lineNum > 30) {
				break
			}
		} else {
			// 多关键词 AND 检索：统计当前行命中词数与全局覆盖度，优先选完整短语/命中词最多的行作为摘要
			hitsOnLine := 0
			firstTermOnLine := ""
			hasExactPhrase := strings.Contains(lowerLine, lowerQ)
			for i, t := range terms {
				if strings.Contains(lowerLine, t) {
					hitsOnLine++
					if firstTermOnLine == "" {
						firstTermOnLine = t
					}
					if !seenTerm[i] {
						seenTerm[i] = true
						seenCount++
					}
				}
			}
			effectiveHits := hitsOnLine
			if hasExactPhrase {
				effectiveHits = len(terms) + 2
			}
			if effectiveHits > 0 {
				if effectiveHits > bestLineHits || (effectiveHits == bestLineHits && isHeading && !bestLineIsHeading) {
					matchedLine = line
					matchedLineNum = lineNum
					bestLineHits = effectiveHits
					bestLineIsHeading = isHeading
					if hasExactPhrase {
						bestAnchorTerm = lowerQ
					} else {
						bestAnchorTerm = firstTermOnLine
					}
				}
			}
			if seenCount == len(terms) && bestLineHits >= len(terms)+2 && (docTitle != "" || !isMarkdown || lineNum > 30) {
				break
			}
		}
	}

	if len(terms) == 1 {
		if matchedLine == "" {
			return SearchResultItem{}, false
		}
	} else {
		if seenCount < len(terms) || matchedLine == "" {
			return SearchResultItem{}, false
		}
		score = 45
		if bestLineHits > len(terms) {
			score = 75
		} else if bestLineHits >= len(terms) {
			score = 65
		} else {
			score += min(15, bestLineHits*5)
		}
		if bestLineIsHeading {
			score += 15
		}
	}

	// 文件名或文章主标题命中额外加权
	docTitleLower := strings.ToLower(docTitle)
	titleHit := strings.Contains(nameLower, lowerQ) || (docTitle != "" && strings.Contains(docTitleLower, lowerQ))
	if !titleHit && len(terms) > 1 {
		allInTitle := true
		for _, t := range terms {
			if !strings.Contains(nameLower, t) && (docTitle == "" || !strings.Contains(docTitleLower, t)) {
				allInTitle = false
				break
			}
		}
		titleHit = allInTitle
	}
	if titleHit && score < 90 {
		score = 90
	}

	// 格式化 Snippet 片段（关键词周围高亮区域）
	snippet := makeSnippet(matchedLine, bestAnchorTerm, 140)

	if docTitle == "" {
		if rawExt != "" {
			docTitle = strings.TrimSuffix(node.Name, rawExt)
		} else {
			docTitle = node.Name
		}
	}

	cleanPath := strings.TrimPrefix(filepath.ToSlash(node.Path), "/")
	cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
	fullRoute := cleanPrefix + "/" + cleanPath
	if cleanPrefix == "/" {
		fullRoute = "/" + cleanPath
	}

	return SearchResultItem{
		RepoID:     repo.ID,
		RepoName:   repo.Name,
		Path:       cleanPath,
		FullRoute:  fullRoute,
		Title:      docTitle,
		Snippet:    snippet,
		LineNumber: matchedLineNum,
		Ext:        ext,
		ModTime:    node.ModTime,
		Score:      score,
	}, true
}

// indexRunesFold 在 rune 切片中执行 1:1 大小写折叠查找，避免 strings.ToLower 字节长度变化导致越界 Panic
func indexRunesFold(haystack []rune, needle []rune) int {
	nLen := len(needle)
	if nLen == 0 || nLen > len(haystack) {
		return -1
	}
	for i := 0; i <= len(haystack)-nLen; i++ {
		matched := true
		for j := 0; j < nLen; j++ {
			if unicode.ToLower(haystack[i+j]) != needle[j] {
				matched = false
				break
			}
		}
		if matched {
			return i
		}
	}
	return -1
}

// makeSnippet 从命中行截取关键词前后的文字，添加省略号
func makeSnippet(line string, lowerQ string, maxLen int) string {
	line = strings.TrimSpace(line)
	// 去除多余连续空白符
	fields := strings.Fields(line)
	compactLine := strings.Join(fields, " ")

	runes := []rune(compactLine)
	qRunes := []rune(strings.ToLower(lowerQ))
	matchStartRune := indexRunesFold(runes, qRunes)
	if matchStartRune == -1 {
		if len(runes) > maxLen {
			return string(runes[:maxLen]) + "..."
		}
		return compactLine
	}

	qRunesLen := len(qRunes)
	half := (maxLen - qRunesLen) / 2
	if half < 0 {
		half = 0
	}
	start := matchStartRune - half
	prefix := "..."
	if start <= 0 {
		start = 0
		prefix = ""
	}

	end := start + maxLen
	suffix := "..."
	if end >= len(runes) {
		end = len(runes)
		suffix = ""
	}

	return prefix + string(runes[start:end]) + suffix
}
