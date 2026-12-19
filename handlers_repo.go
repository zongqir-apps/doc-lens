package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func (a *App) handleRepos(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=300, stale-while-revalidate=3600")
	_ = json.NewEncoder(w).Encode(a.cfg.Repositories)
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

	w.Header().Set("ETag", cached.ETag)
	if refresh {
		w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate")
	} else {
		// 使用 private, no-cache 配合强 ETag 304 协商：目录未变零字节 304，fsnotify/SWR 刷新后客户端立即感知
		w.Header().Set("Cache-Control", "private, no-cache")
	}

	// 304 条件协商快速返回，0 毫秒零字节穿透
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, cached.ETag) {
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
		if l, err := strconv.Atoi(lStr); err == nil && l > 0 && l <= 50 {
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
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, cachedDoc.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(cachedDoc.JSONBytes)
}

func (a *App) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode([]SearchResultItem{})
		return
	}

	repoID := r.URL.Query().Get("repo")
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

	results, err := a.rm.SearchContext(r.Context(), repoID, q, mode, limit)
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

	if _, sErr := os.Stat(absPath); sErr != nil {
		dedupRel := deduplicatePathSegments(relPath)
		if dedupRel != relPath {
			if dAbs, dErr := a.rm.SafeResolve(repo, dedupRel); dErr == nil {
				if _, sdErr := os.Stat(dAbs); sdErr == nil {
					absPath = dAbs
				}
			}
		}
	}

	ext := strings.ToLower(filepath.Ext(absPath))
	if !allowedRawExtensions[ext] {
		http.Error(w, "forbidden file extension", http.StatusForbidden)
		return
	}

	// 针对 HTML 与 SVG 实施沙箱化 CSP 与防嗅探，杜绝同源 XSS 攻击
	if ext == ".html" || ext == ".htm" {
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob: https:;")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	} else if ext == ".svg" {
		w.Header().Set("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self' data:;")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}

	http.ServeFile(w, r, absPath)
}
