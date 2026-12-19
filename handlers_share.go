package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

func (a *App) handleShares(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		repo := r.URL.Query().Get("repo")
		path := r.URL.Query().Get("path")
		if repo != "" && path != "" {
			share := a.sm.GetDocShare(repo, path)
			writeJSON(w, http.StatusOK, map[string]any{"share": share})
			return
		}
		shares := a.sm.ListShares(repo, path)
		writeJSON(w, http.StatusOK, shares)
		return
	}

	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req struct {
			RepoID     string `json:"repo_id"`
			RelPath    string `json:"rel_path"`
			DocTitle   string `json:"doc_title"`
			ExpireDays int    `json:"expire_days"`
			Passcode   string `json:"passcode"`
			Type       string `json:"type"` // "doc" (默认) 或 "folder" (专栏目录)
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json")
			return
		}
		if req.RepoID == "" || req.RelPath == "" {
			writeJSONError(w, http.StatusBadRequest, "repo_id and rel_path are required")
			return
		}

		targetType := strings.TrimSpace(req.Type)
		if targetType == "" {
			targetType = "doc"
		}
		if targetType != "doc" && targetType != "folder" {
			writeJSONError(w, http.StatusBadRequest, "invalid share type")
			return
		}

		repo, err := a.rm.GetRepoByID(req.RepoID)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repo not found")
			return
		}
		cleanRel := cleanDocRelPath(repo, req.RelPath)

		if targetType == "folder" {
			absPath, err := a.rm.SafeResolve(repo, cleanRel)
			if err != nil {
				writeJSONError(w, http.StatusNotFound, "directory not found")
				return
			}
			info, err := os.Stat(absPath)
			if err != nil || !info.IsDir() {
				writeJSONError(w, http.StatusBadRequest, "target is not a directory")
				return
			}
		} else {
			if _, err := a.rm.GetCachedFile(repo, cleanRel); err != nil {
				writeJSONError(w, http.StatusNotFound, "target doc not found")
				return
			}
		}

		docTitle := req.DocTitle
		if docTitle == "" {
			docTitle = filepath.Base(cleanRel)
		}

		item, err := a.sm.CreateShare(req.RepoID, cleanRel, docTitle, req.ExpireDays, req.Passcode, targetType)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to create share")
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"share":    item,
			"url":      "/s/" + item.ID,
			"share_id": item.ID,
		})
		return
	}

	if r.Method == http.MethodPut {
		r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
		var req struct {
			ShareID    string  `json:"share_id"`
			ExpireDays *int    `json:"expire_days"`
			Passcode   *string `json:"passcode"`
			Disabled   *bool   `json:"disabled"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid json")
			return
		}
		if req.ShareID == "" {
			writeJSONError(w, http.StatusBadRequest, "share_id is required")
			return
		}
		item, err := a.sm.UpdateShare(req.ShareID, req.ExpireDays, req.Passcode, req.Disabled)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "failed to update share")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"share":    item,
			"url":      "/s/" + item.ID,
			"share_id": item.ID,
		})
		return
	}

	writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
}

func (a *App) handleShareItem(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	id := strings.TrimPrefix(r.URL.Path, "/api/shares/")
	id = strings.TrimSpace(id)
	if id == "" {
		writeJSONError(w, http.StatusBadRequest, "missing share id")
		return
	}

	if err := a.sm.DeleteShare(id); err != nil {
		if errors.Is(err, ErrShareNotFound) {
			writeJSONError(w, http.StatusNotFound, "share not found")
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "failed to delete share")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{"success": true})
}

type SharedFolderNode struct {
	Name     string              `json:"name"`
	SubPath  string              `json:"subpath"`
	IsDir    bool                `json:"is_dir"`
	Ext      string              `json:"ext,omitempty"`
	Children []*SharedFolderNode `json:"children,omitempty"`
}

func findTreeNodeByRel(root *TreeNode, targetRel string) *TreeNode {
	if root == nil {
		return nil
	}
	cleanTarget := filepath.ToSlash(filepath.Clean(targetRel))
	cleanTarget = strings.Trim(cleanTarget, "/")
	if cleanTarget == "." {
		cleanTarget = ""
	}
	cleanRoot := filepath.ToSlash(filepath.Clean(root.Path))
	cleanRoot = strings.Trim(cleanRoot, "/")
	if cleanRoot == "." {
		cleanRoot = ""
	}
	if cleanRoot == cleanTarget {
		return root
	}
	for _, child := range root.Children {
		if found := findTreeNodeByRel(child, cleanTarget); found != nil {
			return found
		}
	}
	return nil
}

func buildSharedFolderTree(node *TreeNode, baseRel string) *SharedFolderNode {
	if node == nil {
		return nil
	}
	cleanBase := filepath.ToSlash(filepath.Clean(baseRel))
	cleanBase = strings.Trim(cleanBase, "/")
	if cleanBase == "." {
		cleanBase = ""
	}

	cleanNodePath := filepath.ToSlash(filepath.Clean(node.Path))
	cleanNodePath = strings.Trim(cleanNodePath, "/")
	if cleanNodePath == "." {
		cleanNodePath = ""
	}

	subpath := cleanNodePath
	if cleanBase != "" {
		subpath = strings.TrimPrefix(subpath, cleanBase)
		subpath = strings.Trim(subpath, "/")
	}

	sNode := &SharedFolderNode{
		Name:    node.Name,
		SubPath: subpath,
		IsDir:   node.IsDir,
		Ext:     node.Ext,
	}
	for _, c := range node.Children {
		sNode.Children = append(sNode.Children, buildSharedFolderTree(c, baseRel))
	}
	return sNode
}

func findFirstFileSubpath(node *SharedFolderNode) string {
	if node == nil {
		return ""
	}
	if !node.IsDir && node.SubPath != "" {
		return node.SubPath
	}
	for _, c := range node.Children {
		if f := findFirstFileSubpath(c); f != "" {
			return f
		}
	}
	return ""
}

// 分享附件后缀白名单：绝不放行 .md/.markdown/.txt/.json 等文档源码，彻底杜绝单篇分享读取同目录/全库隐私文档
var allowedShareMediaExtensions = map[string]bool{
	".png":  true,
	".jpg":  true,
	".jpeg": true,
	".gif":  true,
	".webp": true,
	".avif": true,
	".ico":  true,
	".svg":  true,
	".mp4":  true,
	".webm": true,
	".mp3":  true,
	".wav":  true,
	".ogg":  true,
}

var allowedShareWebStaticExtensions = map[string]bool{
	".css":   true,
	".js":    true,
	".woff2": true,
	".woff":  true,
	".ttf":   true,
	".eot":   true,
	".json":  true,
}

var allowedShareWebExtensions = map[string]bool{
	".html": true,
	".htm":  true,
	".css":  true,
	".js":   true,
}

func isAllowedShareRawExt(item *ShareItem, ext string) bool {
	if allowedShareMediaExtensions[ext] {
		return true
	}
	if ext == ".pdf" {
		if item.Type == "folder" {
			return true
		}
		return strings.EqualFold(filepath.Ext(item.RelPath), ".pdf")
	}
	if allowedShareWebExtensions[ext] || allowedShareWebStaticExtensions[ext] {
		if item.Type == "folder" {
			return true
		}
		docExt := strings.ToLower(filepath.Ext(item.RelPath))
		return docExt == ".html" || docExt == ".htm"
	}
	return false
}

func isAllowedSingleDocShareRawTarget(item *ShareItem, targetRel, ext string) bool {
	cleanShareRel := strings.TrimPrefix(filepath.ToSlash(filepath.Clean(item.RelPath)), "/")
	cleanTargetRel := strings.TrimPrefix(filepath.ToSlash(filepath.Clean(targetRel)), "/")
	shareExt := strings.ToLower(filepath.Ext(cleanShareRel))

	if shareExt == ".pdf" {
		return cleanTargetRel == cleanShareRel
	}
	if shareExt == ".html" || shareExt == ".htm" {
		if cleanTargetRel == cleanShareRel {
			return true
		}
		// 仅允许加载该 HTML 的静态附属资源，禁止读取同级其它 .html/.htm/.pdf/.md
		if allowedShareMediaExtensions[ext] || allowedShareWebStaticExtensions[ext] {
			return true
		}
		return false
	}
	// 单篇 Markdown / 文本分享：仅允许同级媒体资源（禁止 sibling .html/.htm/.pdf/.md/.js/.css）
	return allowedShareMediaExtensions[ext]
}

func (a *App) shareCookieSecret() string {
	if a.cfg != nil {
		return a.cfg.Auth.SessionSecret
	}
	return ""
}

// verifySharePasscode 统一校验分享提取码并实施单分享+IP 防爆破锁定、常量时间比对与 HttpOnly 限域 Cookie 续期
func (a *App) verifySharePasscode(w http.ResponseWriter, r *http.Request, item *ShareItem, passcode string, detailedJSON bool) bool {
	if item.Passcode == "" {
		return true
	}
	secret := a.shareCookieSecret()
	// 优先验证已解锁的限域 HttpOnly Cookie（供 <img>/<audio> 无 URL 明文密码安全直读）
	if passcode == "" && secret != "" && ValidateShareUnlockCookie(r, secret, item.ID, item.Passcode) {
		return true
	}

	limitKey := GetClientIP(r) + ":" + item.ID
	aggKey := "share:" + item.ID
	if !sharePassLimiter.Allow(limitKey) || !shareAggregateLimiter.AllowWithLimit(aggKey, 25) {
		w.Header().Set("Retry-After", "900")
		writeJSONError(w, http.StatusTooManyRequests, "too many passcode attempts, locked for 15 minutes")
		return false
	}
	if !ValidateSharePasscode(item.Passcode, passcode) {
		// 仅在访客实际提交了错误密码时计入失败次数（首次空白请求触发密码弹窗不计数）
		if strings.TrimSpace(passcode) != "" {
			sharePassLimiter.RecordFail(limitKey)
			shareAggregateLimiter.RecordFail(aggKey)
		}
		if detailedJSON {
			writeJSON(w, http.StatusUnauthorized, map[string]any{
				"error":      "need_passcode",
				"title":      item.DocTitle,
				"created_at": item.CreatedAt,
				"has_pass":   true,
			})
		} else {
			writeJSONError(w, http.StatusUnauthorized, "invalid passcode")
		}
		return false
	}
	sharePassLimiter.Reset(limitKey)
	if secret != "" {
		SetShareUnlockCookie(w, r, secret, item.ID, item.Passcode)
	}
	return true
}

func extractRequestPasscode(r *http.Request) string {
	// 优先读取安全请求头，Query 仅作为历史调用兼容兜底
	if p := strings.TrimSpace(r.Header.Get("X-DocLens-Passcode")); p != "" {
		return p
	}
	return strings.TrimSpace(r.URL.Query().Get("passcode"))
}

func setShareCacheControl(w http.ResponseWriter, item *ShareItem, publicHeader string) {
	if item.Passcode != "" {
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Add("Vary", "X-DocLens-Passcode, Cookie")
		return
	}
	w.Header().Set("Cache-Control", publicHeader)
}

func (a *App) handleShareContent(w http.ResponseWriter, r *http.Request) {
	shareID := r.URL.Query().Get("id")
	if shareID == "" {
		writeJSONError(w, http.StatusBadRequest, "missing share id")
		return
	}

	item, err := a.sm.GetShare(shareID)
	if err != nil {
		if errors.Is(err, ErrShareDisabled) {
			title := ""
			if item != nil {
				title = item.DocTitle
			}
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "disabled", "title": title})
			return
		}
		if errors.Is(err, ErrShareExpired) {
			writeJSON(w, http.StatusGone, map[string]any{"error": "expired"})
			return
		}
		writeJSON(w, http.StatusNotFound, map[string]any{"error": "not_found"})
		return
	}

	passcode := extractRequestPasscode(r)
	if !a.verifySharePasscode(w, r, item, passcode, true) {
		return
	}

	// 访客成功读取，递增阅读计数
	a.sm.IncrementViewCount(shareID)

	repo, err := a.rm.GetRepoByID(item.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "repo not found")
		return
	}

	// 专栏/目录分享模式
	if item.Type == "folder" {
		fullTree, err := a.rm.GetTree(item.RepoID, false)
		if err != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to load tree")
			return
		}
		rawFolderNode := findTreeNodeByRel(fullTree, item.RelPath)
		if rawFolderNode == nil {
			writeJSONError(w, http.StatusNotFound, "shared folder not found")
			return
		}

		folderTree := buildSharedFolderTree(rawFolderNode, item.RelPath)
		folderTree.Name = item.DocTitle // 顶层根节点采用专栏标题

		rawSubpath := strings.TrimSpace(r.URL.Query().Get("subpath"))
		var requestedSubpath string
		if rawSubpath != "" && rawSubpath != "." && rawSubpath != "/" {
			requestedSubpath = filepath.ToSlash(filepath.Clean(filepath.FromSlash(rawSubpath)))
			requestedSubpath = strings.Trim(requestedSubpath, "/")
			if requestedSubpath == "." {
				requestedSubpath = ""
			}
		}

		// 安全防穿透：禁止以 .. 开头
		if strings.HasPrefix(requestedSubpath, "..") {
			writeJSONError(w, http.StatusForbidden, "forbidden path traversal")
			return
		}

		activeSubpath := requestedSubpath
		if activeSubpath == "" {
			// 自动查找 README.md / index.md，或第一篇可用文档
			candidates := []string{"README.md", "index.md", "readme.md", "Index.md"}
			for _, cand := range candidates {
				candRel := filepath.ToSlash(filepath.Clean(filepath.Join(item.RelPath, cand)))
				if _, err := a.rm.GetCachedFile(repo, candRel); err == nil {
					activeSubpath = cand
					break
				}
			}
			if activeSubpath == "" {
				activeSubpath = findFirstFileSubpath(folderTree)
			}
		}

		var cachedDoc *CachedDoc
		if activeSubpath != "" {
			targetRel := filepath.ToSlash(filepath.Clean(filepath.Join(item.RelPath, activeSubpath)))
			if !isWithinSubtree(targetRel, item.RelPath) {
				writeJSONError(w, http.StatusForbidden, "forbidden path")
				return
			}
			doc, err := a.rm.GetCachedFile(repo, targetRel)
			if err != nil {
				writeJSONError(w, http.StatusNotFound, "file not found")
				return
			}
			// 复查解析后实际路径，防止 deduplicatePathSegments 或 .md 回退越出专栏目录
			if !isWithinSubtree(doc.Resp.RelPath, item.RelPath) {
				writeJSONError(w, http.StatusForbidden, "forbidden path")
				return
			}
			cachedDoc = doc
		}

		resp := map[string]any{
			"id":           item.ID,
			"type":         "folder",
			"is_folder":    true,
			"title":        item.DocTitle,
			"folder_path":  item.RelPath,
			"repo_name":    repo.Name,
			"tree":         folderTree,
			"subpath":      activeSubpath,
			"created_at":   item.CreatedAt,
			"expires_at":   item.ExpiresAt,
			"view_count":   item.ViewCount,
			"has_passcode": item.Passcode != "",
			"tts_enabled":  a.ttsAvailable(),
		}
		if cachedDoc != nil {
			resp["doc_title"] = filepath.Base(activeSubpath)
			resp["path"] = cachedDoc.Resp.Path
			resp["rel_path"] = cachedDoc.Resp.RelPath
			resp["doc_type"] = cachedDoc.Resp.Type
			resp["content"] = cachedDoc.Resp.Content
			if len(cachedDoc.Resp.Frontmatter) > 0 {
				resp["frontmatter"] = cachedDoc.Resp.Frontmatter
				resp["raw_frontmatter"] = cachedDoc.Resp.RawFrontmatter
			}
			resp["size"] = cachedDoc.Resp.Size
			resp["lines"] = cachedDoc.Resp.Lines
			resp["mod_time"] = cachedDoc.Resp.ModTime
		} else {
			resp["doc_title"] = item.DocTitle
			resp["doc_type"] = "markdown"
			resp["content"] = "# " + item.DocTitle + "\n\n（该专栏暂无可用文档）"
			resp["size"] = 0
			resp["lines"] = 3
			resp["mod_time"] = item.CreatedAt.Unix()
		}

		setShareCacheControl(w, item, "private, no-cache")
		writeJSON(w, http.StatusOK, resp)
		return
	}

	cachedDoc, err := a.rm.GetCachedFile(repo, item.RelPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}
	if filepath.ToSlash(filepath.Clean(cachedDoc.Resp.RelPath)) != filepath.ToSlash(filepath.Clean(item.RelPath)) {
		writeJSONError(w, http.StatusForbidden, "forbidden path")
		return
	}

	resp := map[string]any{
		"id":           item.ID,
		"type":         cachedDoc.Resp.Type,
		"is_folder":    false,
		"title":        item.DocTitle,
		"path":         cachedDoc.Resp.Path,
		"rel_path":     item.RelPath,
		"content":      cachedDoc.Resp.Content,
		"size":         cachedDoc.Resp.Size,
		"lines":        cachedDoc.Resp.Lines,
		"mod_time":     cachedDoc.Resp.ModTime,
		"repo_name":    repo.Name,
		"created_at":   item.CreatedAt,
		"expires_at":   item.ExpiresAt,
		"view_count":   item.ViewCount,
		"has_passcode": item.Passcode != "",
		"tts_enabled":  a.ttsAvailable(),
	}
	if len(cachedDoc.Resp.Frontmatter) > 0 {
		resp["frontmatter"] = cachedDoc.Resp.Frontmatter
		resp["raw_frontmatter"] = cachedDoc.Resp.RawFrontmatter
	}

	setShareCacheControl(w, item, "private, no-cache")
	writeJSON(w, http.StatusOK, resp)
}

func (a *App) handleShareAudio(w http.ResponseWriter, r *http.Request) {
	item, err := a.sm.GetShare(r.URL.Query().Get("id"))
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "share not found or expired")
		return
	}
	passcode := extractRequestPasscode(r)
	if !a.verifySharePasscode(w, r, item, passcode, false) {
		return
	}
	repo, err := a.rm.GetRepoByID(item.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "repo not found")
		return
	}
	relPath := item.RelPath
	if item.Type == "folder" {
		subpath := strings.Trim(filepath.ToSlash(filepath.Clean(filepath.FromSlash(r.URL.Query().Get("subpath")))), "/")
		if subpath == "" || subpath == "." {
			writeJSONError(w, http.StatusBadRequest, "missing chapter")
			return
		}
		if strings.HasPrefix(subpath, "..") {
			writeJSONError(w, http.StatusForbidden, "chapter outside shared folder")
			return
		}
		relPath = filepath.ToSlash(filepath.Clean(filepath.Join(item.RelPath, subpath)))
		if !isWithinSubtree(relPath, item.RelPath) {
			writeJSONError(w, http.StatusForbidden, "chapter outside shared folder")
			return
		}
	}
	doc, err := a.rm.GetCachedFile(repo, relPath)
	if err != nil || doc.Resp.Type != "markdown" {
		writeJSONError(w, http.StatusNotFound, "shared article not found")
		return
	}
	if item.Type == "folder" {
		if !isWithinSubtree(doc.Resp.RelPath, item.RelPath) {
			writeJSONError(w, http.StatusForbidden, "chapter outside shared folder")
			return
		}
	} else if filepath.ToSlash(filepath.Clean(doc.Resp.RelPath)) != filepath.ToSlash(filepath.Clean(item.RelPath)) {
		writeJSONError(w, http.StatusForbidden, "forbidden path")
		return
	}
	relPath = doc.Resp.RelPath
	voice, err := NormalizeVoice(r.URL.Query().Get("voice"))
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid voice")
		return
	}
	cacheFile := a.tts.getAudioCachePath(item.RepoID, relPath, voice, doc.ModTime)
	fi, sErr := os.Stat(cacheFile)
	if sErr != nil || fi.Size() <= 1024 {
		// 对未命中缓存的免登音频合成实施单 IP + 全局双层限流，防止恶意刷盘/刷进程
		if !globalShareTTSLimiter.Allow(GetClientIP(r), 0.2, 3.0) || !globalShareTTSLimiter.Allow("global_share_tts", 10.0/60.0, 5.0) {
			w.Header().Set("Retry-After", "10")
			writeJSONError(w, http.StatusTooManyRequests, "audio synthesis rate limit exceeded")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()
		cacheFile, err = a.tts.Synthesize(ctx, item.RepoID, relPath, voice, doc.ModTime, doc.Resp.Content)
		if err != nil {
			if errors.Is(err, ErrTTSUnavailable) {
				writeJSONError(w, http.StatusServiceUnavailable, "audio unavailable")
				return
			}
			writeJSONError(w, http.StatusInternalServerError, "audio unavailable")
			return
		}
	} else if r.Header.Get("Range") == "" && r.Header.Get("If-Range") == "" && time.Since(fi.ModTime()) >= time.Hour {
		now := time.Now()
		_ = os.Chtimes(cacheFile, now, now)
	}
	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeFile(w, r, cacheFile)
}

func isWithinSubtree(target, base string) bool {
	targetNorm := strings.Trim(filepath.ToSlash(filepath.Clean(target)), "/")
	baseNorm := strings.Trim(filepath.ToSlash(filepath.Clean(base)), "/")
	if targetNorm == "." || strings.HasPrefix(targetNorm, "..") {
		return false
	}
	if baseNorm == "" || baseNorm == "." {
		return !strings.HasPrefix(targetNorm, "..")
	}
	return targetNorm == baseNorm || strings.HasPrefix(targetNorm, baseNorm+"/")
}

func (a *App) handleShareRaw(w http.ResponseWriter, r *http.Request) {
	shareID := r.URL.Query().Get("id")
	file := r.URL.Query().Get("file")
	subpath := r.URL.Query().Get("subpath")
	passcode := extractRequestPasscode(r)

	if shareID == "" || file == "" {
		writeJSONError(w, http.StatusBadRequest, "missing parameters")
		return
	}

	item, err := a.sm.GetShare(shareID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "share not found or expired")
		return
	}

	if !a.verifySharePasscode(w, r, item, passcode, false) {
		return
	}

	repo, err := a.rm.GetRepoByID(item.RepoID)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "repo not found")
		return
	}

	cleanFile := filepath.ToSlash(filepath.Clean(filepath.FromSlash(file)))
	cleanFile = strings.TrimPrefix(cleanFile, "/")
	if cleanFile == "" || cleanFile == "." {
		writeJSONError(w, http.StatusForbidden, "forbidden path")
		return
	}

	var absPath string
	var matchedTargetRel string
	if item.Type == "folder" {
		folderDir := filepath.ToSlash(filepath.Clean(item.RelPath))
		var targetRel string
		if subpath != "" {
			cleanSub := filepath.ToSlash(filepath.Clean(filepath.FromSlash(subpath)))
			if strings.HasPrefix(cleanSub, "..") {
				writeJSONError(w, http.StatusForbidden, "forbidden subpath")
				return
			}
			docSubDir := filepath.ToSlash(filepath.Dir(cleanSub))
			if docSubDir != "." && docSubDir != "/" {
				targetRel = filepath.ToSlash(filepath.Clean(filepath.Join(folderDir, docSubDir, cleanFile)))
			}
		}
		if targetRel == "" {
			targetRel = filepath.ToSlash(filepath.Clean(filepath.Join(folderDir, cleanFile)))
		}

		if !isWithinSubtree(targetRel, folderDir) {
			writeJSONError(w, http.StatusForbidden, "forbidden: path traversal outside shared folder")
			return
		}

		if resolved, err := a.rm.SafeResolve(repo, targetRel); err == nil {
			if st, sErr := os.Stat(resolved); sErr == nil && !st.IsDir() && st.Mode().IsRegular() {
				absPath = resolved
				matchedTargetRel = targetRel
			}
		}
		if absPath == "" && !strings.HasPrefix(cleanFile, "..") {
			// 回退检查：仅允许在 folderDir 内部查找，强制复查子树边界
			fbRel := filepath.ToSlash(filepath.Clean(filepath.Join(folderDir, cleanFile)))
			if isWithinSubtree(fbRel, folderDir) {
				if fbAbs, err := a.rm.SafeResolve(repo, fbRel); err == nil {
					if st, sErr := os.Stat(fbAbs); sErr == nil && !st.IsDir() && st.Mode().IsRegular() {
						absPath = fbAbs
						matchedTargetRel = fbRel
					}
				}
			}
		}
	} else {
		// 单篇文档分享：严格锁定在当前文档所在目录（docDir）内，绝不回退至整个仓库根目录
		if strings.HasPrefix(cleanFile, "..") {
			writeJSONError(w, http.StatusForbidden, "forbidden: path outside shared document scope")
			return
		}
		docDir := filepath.ToSlash(filepath.Clean(filepath.Dir(item.RelPath)))
		targetRel := filepath.ToSlash(filepath.Clean(filepath.Join(docDir, cleanFile)))
		if !isWithinSubtree(targetRel, docDir) {
			writeJSONError(w, http.StatusForbidden, "forbidden: path outside shared document scope")
			return
		}

		ext := strings.ToLower(filepath.Ext(targetRel))
		if !isAllowedShareRawExt(item, ext) || !isAllowedSingleDocShareRawTarget(item, targetRel, ext) {
			writeJSONError(w, http.StatusForbidden, "forbidden file extension")
			return
		}

		resolved, err := a.rm.SafeResolve(repo, targetRel)
		if err != nil {
			writeJSONError(w, http.StatusForbidden, "forbidden")
			return
		}
		if st, sErr := os.Stat(resolved); sErr == nil && !st.IsDir() && st.Mode().IsRegular() {
			absPath = resolved
			matchedTargetRel = targetRel
		}
	}

	if absPath == "" {
		writeJSONError(w, http.StatusNotFound, "file not found")
		return
	}

	ext := strings.ToLower(filepath.Ext(absPath))
	if !isAllowedShareRawExt(item, ext) || (item.Type != "folder" && !isAllowedSingleDocShareRawTarget(item, matchedTargetRel, ext)) {
		writeJSONError(w, http.StatusForbidden, "forbidden file extension")
		return
	}

	applyRawSecurityHeaders(w, ext)
	if item.Passcode != "" {
		w.Header().Set("Cache-Control", "private, no-store")
		w.Header().Add("Vary", "X-DocLens-Passcode, Cookie")
	} else {
		w.Header().Set("Cache-Control", "private, no-cache")
	}
	serveRegularRawFile(w, r, absPath, ext, false)
}
