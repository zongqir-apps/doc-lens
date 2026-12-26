package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func (a *App) handleRepos(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=60, stale-while-revalidate=600")
	_ = json.NewEncoder(w).Encode(a.rm.GetRepoSummaries())
}

func etagMatches(ifNoneMatch, etag string) bool {
	if ifNoneMatch == "" || etag == "" {
		return false
	}
	normTarget := strings.TrimPrefix(strings.TrimSpace(etag), "W/")
	for _, part := range strings.Split(ifNoneMatch, ",") {
		cand := strings.TrimSpace(part)
		if cand == "*" {
			return true
		}
		if strings.TrimPrefix(cand, "W/") == normTarget {
			return true
		}
	}
	return false
}

func applyRawSecurityHeaders(w http.ResponseWriter, ext string) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-cache")
	switch ext {
	case ".md", ".markdown", ".mdown", ".txt":
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; frame-ancestors 'self'")
	case ".html", ".htm":
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob: https:;")
	case ".svg":
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:;")
	case ".pdf":
		w.Header().Set("Content-Security-Policy", "default-src 'none'; object-src 'self'; frame-ancestors 'self'")
		w.Header().Set("Content-Disposition", "inline")
	default:
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; frame-ancestors 'self'")
	}
}

func serveRegularRawFile(w http.ResponseWriter, r *http.Request, absPath string, ext string, applyDefaultCache bool) {
	f, err := os.Open(absPath)
	if err != nil {
		http.Error(w, "file not found", http.StatusNotFound)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() || !info.Mode().IsRegular() {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	if applyDefaultCache {
		applyRawSecurityHeaders(w, ext)
	}
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func (a *App) handleTree(w http.ResponseWriter, r *http.Request) {
	repoID := r.URL.Query().Get("repo")
	if repoID == "" && len(a.cfg.Repositories) > 0 {
		repoID = a.cfg.Repositories[0].ID
	}
	refresh := r.URL.Query().Get("refresh") == "true"

	cached, err := a.rm.GetCachedTree(repoID, refresh)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "repository not found")
		return
	}

	dirParam := strings.TrimSpace(r.URL.Query().Get("dir"))
	maxDepthStr := strings.TrimSpace(r.URL.Query().Get("max_depth"))
	if dirParam != "" || maxDepthStr != "" {
		maxDepth := 2
		if maxDepthStr != "" {
			if n, err := strconv.Atoi(maxDepthStr); err == nil && n > 0 {
				maxDepth = n
			}
		}
		pruned, ok := PruneTreeNode(cached.Root, dirParam, maxDepth)
		if !ok {
			writeJSONError(w, http.StatusNotFound, "directory not found")
			return
		}
		payload, mErr := json.Marshal(pruned)
		if mErr != nil {
			writeJSONError(w, http.StatusInternalServerError, "failed to encode subtree")
			return
		}
		sum := sha256.Sum256(payload)
		subETag := fmt.Sprintf(`"ws_%x"`, sum[:12])
		w.Header().Set("ETag", subETag)
		if refresh {
			w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
		} else {
			w.Header().Set("Cache-Control", "private, no-cache")
		}
		if etagMatches(r.Header.Get("If-None-Match"), subETag) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(payload)
		return
	}

	w.Header().Set("ETag", cached.ETag)
	if refresh {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else {
		// 使用 private, no-cache 配合强 ETag 304 协商：目录未变零字节 304，fsnotify/SWR 刷新后客户端立即感知
		w.Header().Set("Cache-Control", "private, no-cache")
	}

	// 304 条件协商快速返回，0 毫秒零字节穿透
	if etagMatches(r.Header.Get("If-None-Match"), cached.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(cached.JSONBytes)
}

func (a *App) handleRecent(w http.ResponseWriter, r *http.Request) {
	repoID := r.URL.Query().Get("repo")
	if repoID == "" && len(a.cfg.Repositories) > 0 {
		repoID = a.cfg.Repositories[0].ID
	}
	limit := 10
	if lStr := r.URL.Query().Get("limit"); lStr != "" {
		if l, err := strconv.Atoi(lStr); err == nil && l > 0 && l <= 60 {
			limit = l
		}
	}

	recentFiles, err := a.rm.GetRecentFiles(repoID, limit)
	if err != nil {
		writeJSONError(w, http.StatusBadRequest, "failed to load recent files")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=60, stale-while-revalidate=300")
	_ = json.NewEncoder(w).Encode(recentFiles)
}

func (a *App) handleContent(w http.ResponseWriter, r *http.Request) {
	queryPath := r.URL.Query().Get("path")
	repoID := r.URL.Query().Get("repo")

	var repo *RepoConfig
	var relPath string
	var err error

	if repoID != "" {
		repo, err = a.rm.GetRepoByID(repoID)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repository not found")
			return
		}
		relPath = queryPath
	} else {
		// 根据 URL 路径智能匹配仓库
		repo, relPath, err = a.rm.FindRepoByRoute(queryPath)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repository not found")
			return
		}
	}

	cachedDoc, err := a.rm.GetCachedFile(repo, relPath)
	if err != nil {
		writeJSONError(w, http.StatusNotFound, "document not found")
		return
	}

	w.Header().Set("ETag", cachedDoc.ETag)
	w.Header().Set("Cache-Control", "private, max-age=180, stale-while-revalidate=1800")

	// 304 条件协商快速返回
	if etagMatches(r.Header.Get("If-None-Match"), cachedDoc.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(cachedDoc.JSONBytes)
}

const (
	maxBatchContentItems   = 24
	maxBatchSingleDocBytes = 256 * 1024
	maxBatchTotalBytes     = 1536 * 1024
)

type contentBatchRequestItem struct {
	Path string `json:"path"`
	ETag string `json:"etag,omitempty"`
}

type contentBatchRequest struct {
	RepoID string                    `json:"repo,omitempty"`
	Items  []contentBatchRequestItem `json:"items"`
}

type contentBatchResponseItem struct {
	Path        string               `json:"path"`
	ETag        string               `json:"etag,omitempty"`
	NotModified bool                 `json:"not_modified,omitempty"`
	Skipped     string               `json:"skipped,omitempty"`
	Doc         *FileContentResponse `json:"doc,omitempty"`
}

// handleContentBatch 单请求低优批量打包同目录文档，支持客户端携带 ETag 纳秒级跳过未变更正文，并强制单篇与总包字节硬上限
func (a *App) handleContentBatch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, 32*1024)
	var req contentBatchRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSONError(w, http.StatusBadRequest, "invalid json request")
		return
	}

	items := req.Items
	if len(items) > maxBatchContentItems {
		items = items[:maxBatchContentItems]
	}

	var fixedRepo *RepoConfig
	if req.RepoID != "" {
		repo, err := a.rm.GetRepoByID(req.RepoID)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "repository not found")
			return
		}
		fixedRepo = repo
	}

	results := make([]contentBatchResponseItem, 0, len(items))
	seen := make(map[string]struct{}, len(items))
	var totalBytes int64

	for _, item := range items {
		rawPath := strings.TrimSpace(item.Path)
		if rawPath == "" {
			continue
		}
		if _, dup := seen[rawPath]; dup {
			continue
		}
		seen[rawPath] = struct{}{}

		repo := fixedRepo
		relPath := rawPath
		if repo == nil {
			matchedRepo, matchedRel, err := a.rm.FindRepoByRoute(rawPath)
			if err != nil {
				results = append(results, contentBatchResponseItem{Path: rawPath, Skipped: "not_found"})
				continue
			}
			repo = matchedRepo
			relPath = matchedRel
		} else {
			prefix := "/" + strings.Trim(repo.RoutePrefix, "/") + "/"
			if prefix != "//" && strings.HasPrefix(rawPath, prefix) {
				relPath = strings.TrimPrefix(rawPath, prefix)
			}
		}

		// 前置轻探针：超大单文件不经批拉读取，留待用户点击时按需加载
		if absPath, rErr := a.rm.SafeResolve(repo, relPath); rErr == nil {
			if st, sErr := os.Stat(absPath); sErr == nil && !st.IsDir() && st.Size() > maxBatchSingleDocBytes {
				results = append(results, contentBatchResponseItem{Path: rawPath, Skipped: "too_large"})
				continue
			}
		}

		cachedDoc, err := a.rm.GetCachedFile(repo, relPath)
		if err != nil {
			results = append(results, contentBatchResponseItem{Path: rawPath, Skipped: "not_found"})
			continue
		}
		if cachedDoc.Size > maxBatchSingleDocBytes {
			results = append(results, contentBatchResponseItem{Path: rawPath, Skipped: "too_large"})
			continue
		}

		// 元数据增量命中：纳秒级 ETag 一致时零正文回传
		if item.ETag != "" && item.ETag == cachedDoc.ETag {
			results = append(results, contentBatchResponseItem{
				Path:        rawPath,
				ETag:        cachedDoc.ETag,
				NotModified: true,
			})
			continue
		}

		docBytes := int64(len(cachedDoc.Resp.Content))
		if totalBytes > 0 && totalBytes+docBytes > maxBatchTotalBytes {
			results = append(results, contentBatchResponseItem{Path: rawPath, Skipped: "budget_exceeded"})
			continue
		}
		totalBytes += docBytes
		results = append(results, contentBatchResponseItem{
			Path: rawPath,
			ETag: cachedDoc.ETag,
			Doc:  cachedDoc.Resp,
		})
	}

	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, map[string]any{"items": results})
}

func (a *App) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode([]SearchResultItem{})
		return
	}

	repoID := r.URL.Query().Get("repo")
	includeUtility := r.URL.Query().Get("include_utility") == "1" || r.URL.Query().Get("include_utility") == "true"
	if repoID == "all_with_utility" {
		repoID = "all"
		includeUtility = true
	}
	mode := r.URL.Query().Get("mode")
	if mode != "content" {
		mode = "title"
	}

	limit := 35
	if lStr := r.URL.Query().Get("limit"); lStr != "" {
		if l, err := strconv.Atoi(lStr); err == nil && l > 0 && l <= 100 {
			limit = l
		}
	}

	results, err := a.rm.SearchWithOptions(r.Context(), repoID, q, mode, limit, includeUtility)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return
		}
		writeJSONError(w, http.StatusInternalServerError, "search failed")
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, no-cache")
	_ = json.NewEncoder(w).Encode(results)
}

var allowedRawExtensions = map[string]bool{
	".html":     true,
	".htm":      true,
	".md":       true,
	".markdown": true,
	".mdown":    true,
	".txt":      true,
	".json":     true,
	".css":      true,
	".js":       true,
	".svg":      true,
	".png":      true,
	".jpg":      true,
	".jpeg":     true,
	".gif":      true,
	".webp":     true,
	".ico":      true,
	".pdf":      true,
}

func (a *App) handleRaw(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimPrefix(r.URL.Path, "/raw")
	repo, relPath, err := a.rm.FindRepoByRoute(rawPath)
	if err != nil {
		http.Error(w, "repository not found", http.StatusNotFound)
		return
	}

	absPath, err := a.rm.SafeResolve(repo, relPath)
	if err != nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	info, sErr := os.Stat(absPath)
	if sErr != nil {
		dedupRel := deduplicatePathSegments(relPath)
		if dedupRel != relPath {
			if dAbs, dErr := a.rm.SafeResolve(repo, dedupRel); dErr == nil {
				if dInfo, sdErr := os.Stat(dAbs); sdErr == nil {
					absPath = dAbs
					info = dInfo
					sErr = nil
				}
			}
		}
	}
	if sErr != nil {
		http.Error(w, "file not found", http.StatusNotFound)
		return
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}

	ext := strings.ToLower(filepath.Ext(absPath))
	if !allowedRawExtensions[ext] {
		http.Error(w, "forbidden file extension", http.StatusForbidden)
		return
	}

	serveRegularRawFile(w, r, absPath, ext, true)
}
