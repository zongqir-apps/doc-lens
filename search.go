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
	Title      string `json:"title"`       // 提取的 Markdown 标题、技能名或文件名
	Snippet    string `json:"snippet"`     // 命中的上下文摘要或 H1/标签命中提示
	LineNumber int    `json:"line_number"` // 命中行号 (正文检索模式)
	Ext        string `json:"ext"`         // 扩展名
	ModTime    int64  `json:"mod_time"`
	IsSkill    bool   `json:"is_skill,omitempty"`
	SkillName  string `json:"skill_name,omitempty"`
	Score      int    `json:"-"`
}

// Search 执行标题/路径快速匹配或正文全文检索（跨全库默认排除 utility 代码聚合仓）
func (rm *RepoManager) Search(repoID string, query string, mode string, limit int) ([]SearchResultItem, error) {
	return rm.SearchWithOptions(context.Background(), repoID, query, mode, limit, false)
}

// SearchContext 支持透传请求上下文，前端 AbortController 取消或连接断开时立即终止磁盘扫描工作池
func (rm *RepoManager) SearchContext(ctx context.Context, repoID string, query string, mode string, limit int) ([]SearchResultItem, error) {
	return rm.SearchWithOptions(ctx, repoID, query, mode, limit, false)
}

// SearchWithOptions 支持显式控制跨全库检索是否包含 utility 仓库（如 all-code 代码总览）
func (rm *RepoManager) SearchWithOptions(ctx context.Context, repoID string, query string, mode string, limit int, includeUtility bool) ([]SearchResultItem, error) {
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
			if !includeUtility && isUtilityRepoRole(rm.repos[i].Role) {
				continue
			}
			targetRepos = append(targetRepos, &rm.repos[i])
		}
		if len(targetRepos) == 0 {
			for i := range rm.repos {
				targetRepos = append(targetRepos, &rm.repos[i])
			}
		}
	}

	if mode == "content" {
		return rm.searchContent(ctx, targetRepos, q, limit)
	}
	return rm.searchTitlesAndPaths(targetRepos, q, limit)
}

func resolveNodeMetaForSearch(node *TreeNode, docMeta map[string]DocMetaEntry) (title string, isSkill bool, skillName string, meta DocMetaEntry, hasMeta bool) {
	if docMeta != nil {
		if m, ok := docMeta[node.Path]; ok {
			meta = m
			hasMeta = true
		}
	}
	rawExt := filepath.Ext(node.Name)
	baseTitle := node.Name
	if rawExt != "" {
		baseTitle = strings.TrimSuffix(node.Name, rawExt)
	}
	isSkill = isSkillDocFilename(node.Name)
	if isSkill {
		if hasMeta && meta.SkillName != "" {
			skillName = meta.SkillName
		} else {
			skillName = deriveSkillDisplayName(node.Path)
		}
		if skillName != "" {
			return skillName, true, skillName, meta, hasMeta
		}
	}
	return baseTitle, isSkill, skillName, meta, hasMeta
}

// searchTitlesAndPaths 从内存缓存树与轻量元索引中毫秒级检索标题/H1/Frontmatter/Skill 名与路径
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

	buildItem := func(repo *RepoConfig, node *TreeNode, title string, isSkill bool, skillName string, snippet string, score int) SearchResultItem {
		cleanPath := strings.TrimPrefix(filepath.ToSlash(node.Path), "/")
		cleanPrefix := "/" + strings.Trim(repo.RoutePrefix, "/")
		fullRoute := cleanPrefix + "/" + cleanPath
		if cleanPrefix == "/" {
			fullRoute = "/" + cleanPath
		}
		ext := strings.ToLower(filepath.Ext(node.Name))
		return SearchResultItem{
			RepoID:    repo.ID,
			RepoName:  repo.Name,
			Path:      cleanPath,
			FullRoute: fullRoute,
			Title:     title,
			Snippet:   snippet,
			Ext:       ext,
			ModTime:   node.ModTime,
			IsSkill:   isSkill,
			SkillName: skillName,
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
		docMeta := cached.DocMeta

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

				displayTitle, isSkill, skillName, meta, hasMeta := resolveNodeMetaForSearch(node, docMeta)
				nameLower := strings.ToLower(node.Name)
				titleLower := strings.ToLower(displayTitle)
				pathLower := strings.ToLower(node.Path)
				h1Lower := strings.ToLower(meta.H1)
				fmTitleLower := strings.ToLower(meta.FMTitle)
				fmNameLower := strings.ToLower(meta.FMName)
				tagsJoined := strings.Join(meta.Tags, " · ")
				tagsLower := strings.ToLower(tagsJoined)

				score := 0
				snippet := ""

				switch {
				case nameLower == lowerQ || titleLower == lowerQ:
					score = 1000
				case strings.HasPrefix(nameLower, lowerQ) || strings.HasPrefix(titleLower, lowerQ):
					score = 800
				case (fmTitleLower != "" && fmTitleLower == lowerQ) || (h1Lower != "" && h1Lower == lowerQ):
					score = 920
					if meta.FMTitle != "" {
						snippet = meta.FMTitle
					} else {
						snippet = meta.H1
					}
				case (fmTitleLower != "" && strings.HasPrefix(fmTitleLower, lowerQ)) || (h1Lower != "" && strings.HasPrefix(h1Lower, lowerQ)):
					score = 760
					if meta.FMTitle != "" && strings.HasPrefix(fmTitleLower, lowerQ) {
						snippet = meta.FMTitle
					} else {
						snippet = meta.H1
					}
				case strings.Contains(nameLower, lowerQ) || strings.Contains(titleLower, lowerQ):
					score = 620
				case (fmTitleLower != "" && strings.Contains(fmTitleLower, lowerQ)) || (h1Lower != "" && strings.Contains(h1Lower, lowerQ)) || (fmNameLower != "" && strings.Contains(fmNameLower, lowerQ)):
					score = 580
					if meta.FMTitle != "" && strings.Contains(fmTitleLower, lowerQ) {
						snippet = meta.FMTitle
					} else if meta.H1 != "" && strings.Contains(h1Lower, lowerQ) {
						snippet = meta.H1
					} else {
						snippet = meta.FMName
					}
				case tagsLower != "" && strings.Contains(tagsLower, lowerQ):
					score = 520
					snippet = "tags: " + tagsJoined
				case strings.Contains(pathLower, lowerQ):
					score = 320
				case len(terms) > 1:
					metaSearchSpace := titleLower + " " + nameLower + " " + fmTitleLower + " " + h1Lower + " " + fmNameLower + " " + tagsLower
					allInTitle := true
					allInMeta := true
					allInPath := true
					for _, t := range terms {
						if !strings.Contains(nameLower, t) && !strings.Contains(titleLower, t) {
							allInTitle = false
						}
						if !strings.Contains(metaSearchSpace, t) {
							allInMeta = false
						}
						if !strings.Contains(pathLower, t) && !strings.Contains(metaSearchSpace, t) {
							allInPath = false
							break
						}
					}
					if allInTitle {
						score = 520
					} else if allInMeta {
						score = 480
						if meta.H1 != "" {
							snippet = meta.H1
						} else if meta.FMTitle != "" {
							snippet = meta.FMTitle
						} else if tagsJoined != "" {
							snippet = "tags: " + tagsJoined
						}
					} else if allInPath {
						score = 290
					}
				}

				if isSkill && snippet == "" && hasMeta && meta.H1 != "" && !strings.EqualFold(meta.H1, displayTitle) {
					snippet = meta.H1
				}

				if score > 0 {
					results = append(results, buildItem(repo, node, displayTitle, isSkill, skillName, snippet, score))
				} else if enableFuzzy {
					item := buildItem(repo, node, displayTitle, isSkill, skillName, "", 0)
					target := displayTitle + " " + item.Path
					if meta.H1 != "" {
						target += " " + meta.H1
					}
					if meta.FMTitle != "" {
						target += " " + meta.FMTitle
					}
					fuzzyPool = append(fuzzyPool, fuzzyCandidate{
						item:   item,
						target: target,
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
	repo     *RepoConfig
	node     *TreeNode
	meta     DocMetaEntry
	hasMeta  bool
	priority int
}

// searchContent 按元索引命中优先 + 最新修改时间优先 + 并发工作池在白名单文档中扫描正文并评分排序
func (rm *RepoManager) searchContent(parentCtx context.Context, repos []*RepoConfig, query string, limit int) ([]SearchResultItem, error) {
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	ctx, cancel := context.WithTimeout(parentCtx, 4*time.Second)
	defer cancel()

	lowerQ := strings.ToLower(query)
	terms := strings.Fields(lowerQ)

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
		docMeta := cached.DocMeta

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
						var meta DocMetaEntry
						var hasMeta bool
						if docMeta != nil {
							meta, hasMeta = docMeta[node.Path]
						}
						prio := 0
						hay := strings.ToLower(node.Name + " " + node.Path)
						if hasMeta {
							hay += " " + strings.ToLower(meta.DisplayTitle+" "+meta.H1+" "+meta.FMTitle+" "+meta.FMName+" "+strings.Join(meta.Tags, " "))
						}
						if strings.Contains(hay, lowerQ) {
							prio = 2
						} else if len(terms) > 1 {
							for _, t := range terms {
								if strings.Contains(hay, t) {
									prio = 1
									break
								}
							}
						}
						candidates = append(candidates, contentSearchCandidate{
							repo:     repo,
							node:     node,
							meta:     meta,
							hasMeta:  hasMeta,
							priority: prio,
						})
					}
				}
			}
			for _, child := range node.Children {
				collectDocNodes(child)
			}
		}
		collectDocNodes(cached.Root)
	}

	// 元数据（文件名/路径/H1/Frontmatter/Skill 名）命中的老文档优先入池，防止被近期边缘词截断饿死
	sort.Slice(candidates, func(i, j int) bool {
		if candidates[i].priority != candidates[j].priority {
			return candidates[i].priority > candidates[j].priority
		}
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
			if isSkillDocFilename(cand.node.Name) {
				item.IsSkill = true
				sn := ""
				if cand.hasMeta && cand.meta.SkillName != "" {
					sn = cand.meta.SkillName
				} else {
					sn = deriveSkillDisplayName(cand.node.Path)
				}
				if sn != "" {
					item.SkillName = sn
					if strings.EqualFold(item.Title, "skill") || item.Title == "" {
						item.Title = sn
					}
				}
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
